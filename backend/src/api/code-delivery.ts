// One-time codes over the providers NestLIKE uses: SMTP mail and MSG91 SMS.
import { createTransport } from "nodemailer";
import type { Config } from "../config.js";
import type { LocalAuthOptions } from "./local-auth.js";

export function createCodeDelivery(
  config: Config,
  send: typeof fetch = fetch,
): LocalAuthOptions["deliverCode"] {
  // Local development only; the configuration refuses it for public origins.
  if (config.AUTH_CODE_DELIVERY === "console")
    return async (contact, code, purpose) => {
      console.info(
        JSON.stringify({
          event: "auth.development_code",
          contact: contact.email ?? contact.phone,
          purpose,
          code,
        }),
      );
    };

  const mail = config.EMAIL_USER
    ? createTransport({
        host: config.EMAIL_HOST,
        service: config.EMAIL_SERVICE,
        port: config.EMAIL_PORT,
        secure: config.EMAIL_PORT !== 587,
        auth: { user: config.EMAIL_USER, pass: config.EMAIL_PASS },
        connectionTimeout: 10_000,
        socketTimeout: 10_000,
      })
    : undefined;

  return async ({ email, phone }, code) => {
    if (email && mail) {
      await mail.sendMail({
        from: config.EMAIL_USER,
        to: email,
        subject: "Your NestLIKE verification code",
        text: `Your verification code is ${code}. It expires in 10 minutes.`,
      });
      return;
    }
    if (phone && config.MSG91_AUTH_KEY && config.MSG91_TEMPLATE_ID) {
      const response = await send("https://control.msg91.com/api/v5/flow", {
        method: "POST",
        headers: {
          authkey: config.MSG91_AUTH_KEY,
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          template_id: config.MSG91_TEMPLATE_ID,
          short_url: "1",
          short_url_expiry: "",
          realTimeResponse: "0",
          recipients: [{ mobiles: `91${phone}`, var1: code, var2: "10" }],
        }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      const result = (await response.json().catch(() => undefined)) as
        { type?: string } | undefined;
      if (!response.ok || result?.type === "error")
        throw new Error("The SMS provider rejected the message.");
      return;
    }
    throw new Error("No delivery provider is configured for this contact.");
  };
}
