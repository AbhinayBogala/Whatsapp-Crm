import type { Metadata } from "next";
import { LEGAL } from "../legal";

export const metadata: Metadata = { title: "Terms of Service" };

export default function TermsPage() {
  const { product, business, contactEmail, address, phone, updated } = LEGAL;
  return (
    <>
      <h1>Terms of Service</h1>
      <p className="text-muted-foreground">Last updated: {updated}</p>

      <p>
        These terms cover your use of {product}, operated by {business}. By
        using the service you agree to them.
      </p>

      <h2>The service</h2>
      <p>
        {product} lets businesses manage WhatsApp conversations, contacts and
        message templates through Meta&apos;s WhatsApp Business Platform.
      </p>

      <h2>Your responsibilities</h2>
      <ul>
        <li>Keep your login details safe and use the service lawfully.</li>
        <li>
          Follow the WhatsApp Business Messaging Policy and Meta&apos;s terms,
          including getting customers&apos; consent before messaging them.
        </li>
        <li>Do not send spam or harmful content.</li>
      </ul>

      <h2>Availability</h2>
      <p>
        We work to keep the service running but do not guarantee it will be
        uninterrupted. Message delivery also depends on Meta&apos;s platform.
      </p>

      <h2>Ending use</h2>
      <p>
        You can stop using the service at any time. We may suspend accounts
        that break these terms or WhatsApp&apos;s policies.
      </p>

      <h2>Liability</h2>
      <p>
        The service is provided as is. To the extent the law allows, we are
        not liable for indirect losses or lost messages.
      </p>

      <h2>Contact</h2>
      <p>
        {business}
        <br />
        {address}
        <br />
        Phone: {phone} ·{" "}
        <a className="underline" href={`mailto:${contactEmail}`}>{contactEmail}</a>
      </p>
    </>
  );
}
