import type { GatewayId, PaymentGateway } from '../types'
import { cashfree } from './cashfree'
import { razorpay } from './razorpay'
import { stripe } from './stripe'

/**
 * Every payment gateway DevilX can create links with. Adding one (PayU,
 * PhonePe, PayPal…) means one more file implementing PaymentGateway and
 * one line here; the rest of the app works through this interface.
 */
export const GATEWAYS: Record<GatewayId, PaymentGateway> = {
  razorpay,
  cashfree,
  stripe,
}

export function getGateway(id: GatewayId): PaymentGateway {
  return GATEWAYS[id]
}
