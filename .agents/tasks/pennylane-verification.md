# Pennylane Integration — Verification Record

## Verification command

```
npx tsc --noEmit
```

Run from: `/Users/tuananh/dev/perso/Perso/invoice-collector`

## Result

**Exit code:** 0 (success — no type errors)

## Iteration 2 (review fixes)

Fixes applied from `pennylane-review.json`:
1. Added NaN guard after `parseInt(secretParams.supplier_id.value, 10)`: throws `Error` with the bad value in the message before any API call.
2. Reverted `package-lock.json` to HEAD with `git checkout -- package-lock.json`.

Re-verified: `npx tsc --noEmit` → exit code 0.

## What was implemented

File: `src/integration/pennylaneIntegration.ts`

| Change | Detail |
|---|---|
| `state` | `'planned'` → `'active'` |
| `params.api_key` | Added — `password` type, mandatory. Bearer token for Pennylane API. |
| `params.supplier_id` | Added — `text` type, mandatory. Pennylane numeric supplier ID. Required by `/supplier_invoices/import`. |
| `sendInvoice` | Uploads PDF via `POST /api/external/v2/file_attachments` (multipart) when `invoice.data` is set and `mimetype === 'application/pdf'`, then creates the invoice via `POST /api/external/v2/supplier_invoices/import` (JSON). Errors are caught and re-thrown with descriptive messages. |
| `sendNotificationDisconnected` | Logs a `console.warn` — Pennylane has no disconnect webhook. Does not throw. |

## API reference used

- Base URL: `https://app.pennylane.com/api/external/v2`
- File upload: `POST /file_attachments` — multipart/form-data, returns `{ id, filename, status }`
- Invoice create: `POST /supplier_invoices/import` — JSON body
- Auth: `Authorization: Bearer <api_key>`
- Docs: https://pennylane.readme.io/docs/supplier-invoicing

## Notes

- `currency_tax` is set to `'0.00'` and `currency_amount_before_tax` equals `currency_amount` because VAT
  information is not present in `CompleteInvoice`. Users should adjust accounting entries in Pennylane if
  their invoices include VAT.
- `deadline` defaults to the invoice date when not supplied by the collector.
- `supplier_id` must be the Pennylane-internal numeric ID of the supplier, configured once per integration
  secret. It is required by the Pennylane v2 import endpoint.
