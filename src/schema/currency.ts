import { z } from 'zod'
import { AuditFields, EntityStatusSchema, RichDocSchema, idSchema } from './common'

const localIdSchema = z.string().min(1)

export const RealCurrencyCodeSchema = z.string().min(1).max(16)
export const DEFAULT_REAL_CURRENCY_CODES = [
  'CNY',
  'USD',
  'EUR',
  'JPY',
  'GBP',
  'HKD',
  'TWD',
  'KRW',
  'RUB',
  'INR',
  'THB',
  'SGD'
] as const

export const CurrencyPriceCurrencySchema = z.union([
  z.object({ type: z.literal('world'), currencyId: idSchema }),
  z.object({ type: z.literal('real'), code: RealCurrencyCodeSchema })
])
export type CurrencyPriceCurrency = z.infer<typeof CurrencyPriceCurrencySchema>

export const CurrencyAnchorSchema = z.union([
  z.object({
    id: localIdSchema,
    type: z.literal('currency'),
    targetCurrencyId: idSchema,
    rate: z.number().positive().finite(),
    primary: z.boolean().optional(),
    note: z.string().optional()
  }),
  z.object({
    id: localIdSchema,
    type: z.literal('item'),
    targetEntryId: idSchema.optional(),
    name: z.string().min(1),
    unit: z.string().optional(),
    quantityPerUnit: z.number().positive().finite(),
    price: z
      .object({
        amount: z.number().positive().finite(),
        currency: CurrencyPriceCurrencySchema
      })
      .optional(),
    primary: z.boolean().optional(),
    note: z.string().optional()
  })
])
export type CurrencyAnchor = z.infer<typeof CurrencyAnchorSchema>

export const CurrencyRateSchema = z.object({
  id: localIdSchema,
  targetCurrencyId: idSchema,
  rate: z.number().positive().finite(),
  note: z.string().optional()
})
export type CurrencyRate = z.infer<typeof CurrencyRateSchema>

export const CurrencySchema = z.object({
  id: idSchema,
  title: z.string().min(1),
  code: z.string().optional(),
  symbol: z.string().optional(),
  description: z.string(),
  anchors: z.array(CurrencyAnchorSchema).default([]),
  customRates: z.array(CurrencyRateSchema).default([]),
  body: RichDocSchema,
  bodyText: z.string(),
  tags: z.array(z.string()),
  status: EntityStatusSchema,
  deletedAt: z.string().optional(),
  ...AuditFields
})
export type Currency = z.infer<typeof CurrencySchema>
