import { describe, expect, it, vi } from "vitest"
import { renderToString } from "react-dom/server"
import { NextIntlClientProvider } from "next-intl"

import en from "../../../messages/en.json"
import es from "../../../messages/es.json"
import ko from "../../../messages/ko.json"
import pt from "../../../messages/pt.json"
import type { SimDefinition } from "@/lib/automations/simulate"
import { AutomationPreviewPanel, useAutomationSimulation } from "./automation-preview"

// The panel reads account resources from context; with no provider it
// gets the empty defaults, so the Supabase client is never touched.
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({}) }))

const LOCALES = { en, es, pt, ko }

function Harness({ definition }: { definition: SimDefinition }) {
  const sim = useAutomationSimulation(definition)
  return (
    <AutomationPreviewPanel
      sim={sim}
      definition={definition}
      onClose={() => {}}
      onFocusStep={() => {}}
    />
  )
}

/** Render the opening state of the preview and return the HTML. */
function renderPreview(locale: keyof typeof LOCALES, definition: SimDefinition) {
  const errors: string[] = []
  const html = renderToString(
    <NextIntlClientProvider
      locale={locale}
      messages={LOCALES[locale]}
      timeZone="UTC"
      onError={(e) => errors.push(e.message)}
    >
      <Harness definition={definition} />
    </NextIntlClientProvider>,
  )
  return { html, errors }
}

const keywordMenu: SimDefinition = {
  trigger_type: "keyword_match",
  trigger_config: { keywords: ["pricing"], match_type: "contains" },
  steps: [
    { cid: "a", step_type: "send_message", step_config: { text: "Hi {{contact.name}}" } },
    { cid: "b", step_type: "add_tag", step_config: { tag_id: "tag-1" } },
    {
      cid: "c",
      step_type: "condition",
      step_config: { subject: "message_content", value: "pricing" },
      branches: {
        yes: [{ cid: "d", step_type: "wait", step_config: { amount: 5, unit: "minutes" } }],
        no: [{ cid: "e", step_type: "close_conversation", step_config: {} }],
      },
    },
    {
      cid: "f",
      step_type: "send_buttons",
      step_config: {
        kind: "buttons",
        body: "Which plan?",
        buttons: [
          { id: "basic", title: "Basic" },
          { id: "pro", title: "Pro" },
        ],
        wait_for_reply: true,
      },
    },
  ],
}

const failingStep: SimDefinition = {
  trigger_type: "new_message_received",
  trigger_config: {},
  steps: [{ cid: "a", step_type: "send_message", step_config: { text: "" } }],
}

const eventTrigger: SimDefinition = {
  trigger_type: "tag_added",
  trigger_config: {},
  steps: [{ cid: "a", step_type: "send_webhook", step_config: { url: "https://example.com/hook" } }],
}

describe("AutomationPreviewPanel", () => {
  it.each(Object.keys(LOCALES) as Array<keyof typeof LOCALES>)(
    "renders every scenario in %s without a missing or malformed label",
    (locale) => {
      for (const definition of [keywordMenu, failingStep, eventTrigger]) {
        const { html, errors } = renderPreview(locale, definition)
        expect(errors).toEqual([])
        expect(html.length).toBeGreaterThan(500)
      }
    },
  )

  it("plays the suggested opening message through the steps", () => {
    const { html } = renderPreview("en", keywordMenu)
    // The first keyword is the suggested customer message, and it fires.
    expect(html).toContain("pricing")
    expect(html).toContain("Triggered")
    // The message step's text and the tappable menu both reach the chat.
    expect(html).toContain("Which plan?")
    expect(html).toContain("Basic")
  })

  it("reports a step that would fail", () => {
    const { html } = renderPreview("en", failingStep)
    expect(html).toContain("This step would fail")
    expect(html).toContain("The message text is empty.")
  })
})
