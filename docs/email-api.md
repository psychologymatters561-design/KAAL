# Email API: Send Custom Emails Securely

## Overview

The Email API allows you to send custom emails to customers through Resend **without exposing the API key**. This is useful for sending marketing emails, follow-ups, or special offers directly from Claude or any other client.

## Setup

1. **Generate an API Token** (do this once):
   ```bash
   # Create a secure random token
   openssl rand -hex 16
   # Example output: a3f9c2d1e8b4f7a6c9d2e1f0a3b4c5d6
   ```

2. **Store the token in Cloudflare**:
   ```bash
   wrangler secret put EMAIL_API_TOKEN
   # Paste the token when prompted
   ```

3. **Deploy the worker**:
   ```bash
   wrangler deploy
   ```

## Usage

### Send a Custom Email

**Endpoint**: `POST https://kaal-edition.kaal-edition-hq.workers.dev/api/send-email`

**Headers**:
```
X-Email-Token: YOUR_EMAIL_API_TOKEN
Content-Type: application/json
```

**Request Body**:
```json
{
  "to": "customer@example.com",
  "subject": "Special Offer for You",
  "html": "<p>HTML content of the email</p>",
  "from": "KAAL <connect@thekaal.co>"
}
```

**Fields**:
- `to` (required): Recipient email address
- `subject` (required): Email subject line
- `html` (required): HTML content of the email
- `from` (optional): Sender email. Defaults to `MAIL_FROM` from wrangler.toml

**Response**:
```json
{
  "ok": true,
  "id": "email_id_from_resend",
  "email": "customer@example.com"
}
```

### Error Responses

**Missing Token**:
```json
{ "ok": false, "reason": "unauthorized" }
```
Status: `401`

**Invalid Email**:
```json
{ "ok": false, "reason": "invalid-email" }
```
Status: `400`

**Missing Fields**:
```json
{ "ok": false, "reason": "missing-fields", "required": ["to", "subject", "html"] }
```
Status: `400`

**No Resend Key Configured**:
```json
{ "ok": false, "reason": "no-resend-key" }
```
Status: `503`

## Example: Using with Claude

When Claude asks you to send an email to a customer, you can now provide this information:

**Customer Email**: `abhisheksharma302@rocketmail.com`  
**API Token**: `a3f9c2d1e8b4f7a6c9d2e1f0a3b4c5d6`

Then Claude can send the email with:

```bash
curl -X POST "https://kaal-edition.kaal-edition-hq.workers.dev/api/send-email" \
  -H "X-Email-Token: a3f9c2d1e8b4f7a6c9d2e1f0a3b4c5d6" \
  -H "Content-Type: application/json" \
  -d '{
    "to": "abhisheksharma302@rocketmail.com",
    "subject": "A Special Gesture for You, Abhishek",
    "html": "<p>Dear Abhishek,</p><p>...</p>"
  }'
```

## Security

- The email API token is different from your Resend API key
- The Resend API key remains secret and is never exposed
- Each request must include the correct token in the `X-Email-Token` header
- Rate limiting applies per IP address (see worker/kaal-sold-sync.js for details)

## Troubleshooting

**Q: I'm getting a 403 Forbidden error**  
A: The network proxy is blocking the request. This can happen from restricted cloud environments. Use from your local machine or Cloudflare dashboard instead.

**Q: The email endpoint returns 503**  
A: The `RESEND_API_KEY` secret is not set in Cloudflare. Run `wrangler secret put RESEND_API_KEY` with your Resend API key.

**Q: Emails aren't being sent**  
A: Check the response ID returned by the API. You can verify the email was actually sent by checking your Resend dashboard.
