# Suivi Mon Tapis — Africha Shop

Standalone customer-facing website intended for a separate Vercel project.

## Deploy on Vercel
1. Import the GitHub repository `mahfoudkhelili/stock-linge` into Vercel as a **new project**.
2. Set **Root Directory** to `suivimontapis`.
3. No build command is required; this is a static site.
4. Deploy, then use the generated `*.vercel.app` domain.

This project is isolated from the existing admin app by its root directory and separate Vercel project.

## Current scope
- Responsive Africha Shop customer landing page.
- QR scanning through the browser BarcodeDetector API where supported.
- QR image selection fallback where BarcodeDetector is supported.
- Phone-number form UI.

## Not connected yet
Phone lookup and order-status retrieval are intentionally not connected. They must be implemented through a secure Supabase Edge Function that returns only customer-safe tracking information. Do not expose the Supabase service-role key or allow public reads from private order tables in this frontend.
