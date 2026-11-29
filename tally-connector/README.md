# Tally connector

Sends sales invoices and payments received from the Imperial CRM into Tally Prime, every minute.

## Set up on the Tally computer

1. Install Node.js 18 or newer from nodejs.org.
2. Copy this folder to the computer, for example `C:\imperial-tally`.
3. In Tally Prime: **F1 Help → Settings → Connectivity**, set *TallyPrime acts as* to **Both** or **Server**, port **9000**.
   Keep the right company open in Tally.
4. Create `connector.env` in this folder:

   ```
   ERP_URL=https://erp.imperialagro.in
   TALLY_KEY=the same value as TALLY_KEY in the CRM's .env
   ```

5. Test once: open Command Prompt in the folder and run `node connector.js --once`.
6. Keep it running: double-click `run.bat`, or add it to Windows Task Scheduler "At log on".

## In the CRM

- **Settings → Tally**: ledger names (Sales, CGST, SGST, IGST, Round Off, Bank) and the Tally company name for each company.
  The names must match Tally exactly.
- **Invoices** shows *In Tally*, *Waiting for Tally* or the error Tally gave.
- **Download for Tally** gives an XML file you can import by hand (Gateway of Tally → Import → Masters, then Transactions),
  for example if the connector is not set up yet.

## What goes in

| CRM | Tally |
| --- | --- |
| Invoice | Sales voucher: party (bill-wise, New Ref = invoice number), Sales or Export Sales, CGST/SGST or IGST, Round Off |
| Payment received | Receipt voucher: party (On Account) and Bank |
| Client | Party ledger under Sundry Debtors with GSTIN and state, created if missing |

USD invoices are entered in rupees at the rate in Settings → Payments & tax. A voucher is never sent twice: the
connector remembers what Tally accepted in `sent.json`.
