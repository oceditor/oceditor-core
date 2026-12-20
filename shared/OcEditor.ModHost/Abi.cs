using System.Text;

namespace OcEditor.ModHost;

/// <summary>单次 oc_call 的宿主结果。</summary>
public sealed record ModCallResult(byte[] Body)
{
    public static readonly ModCallResult Empty = new(Array.Empty<byte>());
}

/// <summary>宿主日志、外发事件与调用记录。</summary>
public sealed record ModLogEntry(int Level, byte[] Message);

public sealed record ModEmitEntry(byte[] Topic, byte[] Payload);

public sealed record ModCallRecord(uint ApiId, byte[] Body, int Ret);

/// <summary>
/// 模组宿主选项。能力默认拒绝：只有 <see cref="Granted"/> 覆盖的 apiId 才会分发到 handler。
/// </summary>
public sealed class ModHostOptions
{
    public IReadOnlyList<CapabilityName> Granted { get; init; } = Array.Empty<CapabilityName>();
    public IReadOnlyDictionary<uint, Func<byte[], ModCallResult>> Handlers { get; init; } =
        new Dictionary<uint, Func<byte[], ModCallResult>>();
    public Action<int, byte[]>? OnLog { get; init; }
    public Action<byte[], byte[]>? OnEmit { get; init; }
    public Func<long>? NowMs { get; init; }
    public Action<int, byte[]>? OnRandom { get; init; }
    public int WallClockMs { get; init; } = 2000;
}

/// <summary>能力名（与 capabilities.yaml / 生成代码一致）。</summary>
public enum CapabilityName
{
    repoRead = 1,
    repoWrite = 2,
    entity = 3,
    hooks = 4,
    search = 5,
    assets = 6,
    export = 7,
    ui = 8,
    theme = 9,
    storage = 10,
    notify = 11,
    modData = 12
}

public static class ModAbi
{
    public const int Major = 1;
    public const int EventCommand = 5;

    /// <summary>apiId 高 8 位是能力域；域号可映射回能力枚举。</summary>
    public static CapabilityName? CapabilityOf(uint apiId)
    {
        var domain = apiId >> 8;
        if (domain is 0 or > 12) return null;
        return (CapabilityName)domain;
    }

    public static byte[] EncodeEvent(int kind, ReadOnlySpan<byte> body)
    {
        var frame = new byte[5 + body.Length];
        frame[0] = (byte)kind;
        BitConverter.TryWriteBytes(frame.AsSpan(1, 4), body.Length);
        body.CopyTo(frame.AsSpan(5));
        return frame;
    }
}
