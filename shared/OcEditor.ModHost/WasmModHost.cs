using System.Diagnostics;
using OcEditor.Protocol.Generated;
using Wasmtime;

namespace OcEditor.ModHost;

/// <summary>
/// 基于 Wasmtime 的模组宿主。与 Web(WebAssembly) / Android(Chicory) 宿主共享同一份 mod-abi.yaml。
/// </summary>
public sealed class WasmModHost : IDisposable
{
    private readonly Engine _engine;
    private readonly Module _module;
    private readonly Store _store;
    private readonly Instance _instance;
    private readonly Memory _memory;
    private readonly ModHostOptions _options;

    private readonly Func<int, int, int> _start;
    private readonly Func<int, int, int> _onEvent;
    private readonly Func<long> _takeResult;
    private readonly Func<int, int, int, int> _onResume;
    private readonly Func<int> _abiVersion;
    private readonly Func<int, int> _alloc;
    private readonly Action<int, int> _free;
    private readonly Action _stop;

    public List<ModLogEntry> Logs { get; } = new();
    public List<ModCallRecord> Calls { get; } = new();
    public List<ModEmitEntry> Emits { get; } = new();

    public int AbiVersion => _abiVersion();

    private WasmModHost(Engine engine, Module module, Store store, ModHostOptions options)
    {
        _engine = engine;
        _module = module;
        _store = store;
        _options = options;

        var linker = new Linker(engine);
        linker.DefineFunction(ModAbiConstants.ImportModule, "oc_call",
            (Caller caller, int apiId, int reqPtr, int reqLen, int outPtr, int outCap) =>
                HandleCall(caller, apiId, reqPtr, reqLen, outPtr, outCap));
        linker.DefineFunction(ModAbiConstants.ImportModule, "oc_log",
            (Caller caller, int level, int ptr, int len) =>
            {
                var message = Read(caller.GetMemory("memory")!, ptr, len);
                Logs.Add(new ModLogEntry(level, message));
                options.OnLog?.Invoke(level, message);
                return 0;
            });
        linker.DefineFunction(ModAbiConstants.ImportModule, "oc_now_ms",
            (Caller _) => options.NowMs?.Invoke() ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        linker.DefineFunction(ModAbiConstants.ImportModule, "oc_emit",
            (Caller caller, int topicPtr, int topicLen, int payloadPtr, int payloadLen) =>
            {
                var memory = caller.GetMemory("memory")!;
                var topic = Read(memory, topicPtr, topicLen);
                var payload = Read(memory, payloadPtr, payloadLen);
                Emits.Add(new ModEmitEntry(topic, payload));
                options.OnEmit?.Invoke(topic, payload);
                return 0;
            });
        linker.DefineFunction(ModAbiConstants.ImportModule, "oc_rand",
            (Caller caller, int ptr, int len) =>
            {
                var bytes = new byte[len];
                options.OnRandom?.Invoke(len, bytes);
                var memory = caller.GetMemory("memory")!;
                memory.GetSpan(ptr, len).Clear();
                bytes.AsSpan(0, len).CopyTo(memory.GetSpan(ptr, len));
                return len;
            });

        _instance = linker.Instantiate(store, module);
        _memory = _instance.GetMemory("memory") ?? throw new InvalidOperationException("模组缺少 memory 导出");

        _abiVersion = _instance.GetFunction<int>("oc_abi_version")!;
        _alloc = _instance.GetFunction<int, int>("oc_alloc")!;
        _free = _instance.GetAction<int, int>("oc_free")!;
        _start = _instance.GetFunction<int, int, int>("oc_start")!;
        _onEvent = _instance.GetFunction<int, int, int>("oc_on_event")!;
        _takeResult = _instance.GetFunction<long>("oc_take_result")!;
        _onResume = _instance.GetFunction<int, int, int, int>("oc_on_resume")!;
        _stop = _instance.GetAction("oc_stop")!;

        if (AbiVersion != ModAbiConstants.Major)
        {
            throw new InvalidOperationException($"ABI 主版本不匹配：guest={AbiVersion} host={ModAbiConstants.Major}");
        }
    }

    public static WasmModHost Load(ReadOnlySpan<byte> wasm, ModHostOptions options)
    {
        var config = new Config().WithFuelConsumption(true);
        var engine = new Engine(config);
        var module = Module.FromBytes(engine, "mod", wasm);
        var store = new Store(engine);
        store.SetLimits(ModAbiConstants.MemoryBytes, null, 1, 1, 1);
        store.Fuel = (ulong)ModAbiConstants.InstructionBudget;
        return new WasmModHost(engine, module, store, options);
    }

    private static byte[] Read(Memory memory, int ptr, int len)
    {
        if (ptr < 0 || len < 0 || ptr + (long)len > memory.GetLength())
        {
            throw new InvalidOperationException($"guest 内存越界：ptr={ptr} len={len}");
        }
        return memory.GetSpan(ptr, len).ToArray();
    }

    private void Write(int ptr, ReadOnlySpan<byte> bytes)
    {
        if (ptr < 0 || ptr + (long)bytes.Length > _memory.GetLength())
        {
            throw new InvalidOperationException($"guest 内存越界：ptr={ptr} len={bytes.Length}");
        }
        bytes.CopyTo(_memory.GetSpan(ptr, bytes.Length));
    }

    private T WithBudget<T>(string label, Func<T> action)
    {
        _store.Fuel = (ulong)ModAbiConstants.InstructionBudget;
        var watch = Stopwatch.StartNew();
        var result = action();
        watch.Stop();
        if (watch.ElapsedMilliseconds > _options.WallClockMs)
        {
            throw new TimeoutException($"模组 {label} 超过墙钟上限：{watch.ElapsedMilliseconds}ms > {_options.WallClockMs}ms");
        }
        return result;
    }

    private int HandleCall(Caller caller, int apiId, int reqPtr, int reqLen, int outPtr, int outCap)
    {
        if (apiId < 0) return -2;
        var api = (uint)apiId;
        var memory = caller.GetMemory("memory") ?? _memory;
        var request = Read(memory, reqPtr, reqLen);

        if (!ModAbiConstants.ApiNames.ContainsKey(api) || !IsAllowed(api))
        {
            Calls.Add(new ModCallRecord(api, request, -1));
            return -1;
        }

        var handler = _options.Handlers.TryGetValue(api, out var registered)
            ? registered
            : _ => ModCallResult.Empty;
        var result = handler(request);
        if (result.Body.Length > outCap)
        {
            Calls.Add(new ModCallRecord(api, request, -4));
            return -4;
        }
        if (result.Body.Length > 0)
        {
            if (outPtr < 0 || outPtr + (long)result.Body.Length > memory.GetLength()) return -2;
            result.Body.AsSpan().CopyTo(memory.GetSpan(outPtr, result.Body.Length));
        }
        Calls.Add(new ModCallRecord(api, request, result.Body.Length));
        return result.Body.Length;
    }

    private bool IsAllowed(uint apiId)
    {
        var capability = ModAbi.CapabilityOf(apiId);
        return capability is not null && _options.Granted.Contains(capability.Value);
    }

    public int Start(ReadOnlySpan<byte> cfg = default)
    {
        var size = Math.Max(cfg.Length, 1);
        var ptr = _alloc(size);
        var length = cfg.Length;
        if (length > 0) Write(ptr, cfg);
        return WithBudget("oc_start", () => _start(ptr, length));
    }

    public (int Ret, byte[] Result) Event(int kind, ReadOnlySpan<byte> body = default)
    {
        var frame = ModAbi.EncodeEvent(kind, body);
        var ptr = _alloc(frame.Length);
        Write(ptr, frame);
        var ret = WithBudget("oc_on_event", () => _onEvent(ptr, frame.Length));
        var result = TakeResult();
        _free(ptr, frame.Length);
        return (ret, result);
    }

    public (int Ret, byte[] Result) Resume(int token, ReadOnlySpan<byte> body = default)
    {
        var size = Math.Max(body.Length, 1);
        var ptr = _alloc(size);
        var length = body.Length;
        if (length > 0) Write(ptr, body);
        var ret = WithBudget("oc_on_resume", () => _onResume(token, ptr, length));
        var result = TakeResult();
        return (ret, result);
    }

    public byte[] TakeResult()
    {
        var packed = (ulong)_takeResult();
        if (packed == 0) return Array.Empty<byte>();
        var ptr = (int)(packed >> 32);
        var len = (int)(packed & 0xffffffff);
        if (len == 0) return Array.Empty<byte>();
        return Read(_memory, ptr, len);
    }

    public void Stop() => WithBudget("oc_stop", () => { _stop(); return 0; });

    public void Dispose()
    {
        _module.Dispose();
        _engine.Dispose();
        _store.Dispose();
    }
}
