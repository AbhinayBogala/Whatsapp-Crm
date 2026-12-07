import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import {
  setConversationalAutomation,
  validateAutomation,
  type Command,
} from '@/lib/whatsapp/business-profile'
import { invalid, loadProfileContext, metaFailed } from '@/lib/whatsapp/profile-route-helpers'

/**
 * POST /api/whatsapp/profile/automation  { prompts, commands }
 * Ice breakers (tappable starters a customer sees in a new chat) and
 * commands (shown when they type "/"). Owners and admins only.
 */
export async function POST(request: Request) {
  try {
    const ctx = await loadProfileContext()
    if (!ctx.ok) return ctx.response
    const body = (await request.json().catch(() => null)) as {
      prompts?: unknown
      commands?: unknown
    } | null
    if (!body) return invalid('badRequest')
    const prompts = Array.isArray(body.prompts)
      ? body.prompts.filter((p): p is string => typeof p === 'string')
      : []
    const commands = Array.isArray(body.commands)
      ? (body.commands as Partial<Command>[]).map((c) => ({
          command_name: typeof c?.command_name === 'string' ? c.command_name : '',
          command_description: typeof c?.command_description === 'string' ? c.command_description : '',
        }))
      : []
    const checked = validateAutomation({ prompts, commands })
    if (!checked.ok) return invalid(checked.error, checked.values)
    try {
      await setConversationalAutomation(ctx.phoneNumberId, ctx.accessToken, checked.value)
    } catch (err) {
      return metaFailed(err)
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
