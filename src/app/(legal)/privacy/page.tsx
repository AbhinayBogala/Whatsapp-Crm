import type { Metadata } from "next";
import { LEGAL } from "../legal";

export const metadata: Metadata = { title: "Privacy Policy" };

export default function PrivacyPage() {
  const { product, business, contactEmail, address, phone, udyam, updated } = LEGAL;
  return (
    <>
      <h1>Privacy Policy</h1>
      <p className="text-muted-foreground">Last updated: {updated}</p>

      <p>
        {product} is a customer messaging tool operated by {business}. It lets
        businesses send and receive WhatsApp messages with their customers
        through the WhatsApp Business Platform provided by Meta. This policy
        explains what information we handle and how.
      </p>

      <h2>Information we collect</h2>
      <ul>
        <li>Account details of business users: name, email address and login data.</li>
        <li>
          WhatsApp Business details a business connects: WhatsApp Business
          Account ID, phone number ID and the access token Meta issues.
        </li>
        <li>
          Messages and contact details exchanged between a business and its
          customers on WhatsApp: phone number, profile name, message content,
          media and delivery status.
        </li>
        <li>Notes, tags and other records business users add in the app.</li>
      </ul>

      <h2>How we use it</h2>
      <ul>
        <li>To deliver, store and display WhatsApp conversations for the business.</li>
        <li>To send messages and templates the business chooses to send.</li>
        <li>To operate, secure and support the service.</li>
      </ul>
      <p>We do not sell personal information and do not use it for advertising.</p>

      <h2>Sharing</h2>
      <p>
        Messages are sent and received through Meta&apos;s WhatsApp Business
        Platform. Data is stored with our hosting and database providers
        (Vercel and Supabase). We share information only as needed to run the
        service or when required by law.
      </p>

      <h2>Security and retention</h2>
      <p>
        Access tokens are stored encrypted. Data is kept while the business
        account is active, and deleted on request or when the account is closed.
      </p>

      <h2 id="data-deletion">Deleting your data</h2>
      <p>
        To delete your data, email{" "}
        <a className="underline" href={`mailto:${contactEmail}`}>{contactEmail}</a>{" "}
        from the address on your account, or with the phone number you used
        on WhatsApp. We delete the data within 30 days and confirm by email.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about this policy:{" "}
        <a className="underline" href={`mailto:${contactEmail}`}>{contactEmail}</a>
      </p>
      <p>
        {business} (Udyam {udyam})
        <br />
        {address}
        <br />
        Phone: {phone}
      </p>
    </>
  );
}
