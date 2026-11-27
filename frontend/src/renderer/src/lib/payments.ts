import type { PaymentMethod } from '@renderer/types/api';

/** Payment methods the shop can take today. */
export const LIVE_METHODS: PaymentMethod[] = ['cash', 'card', 'credit'];

/** Shown greyed out with "Coming soon" — not usable yet. */
export const SOON_METHODS: PaymentMethod[] = ['qr', 'bank', 'loyalty'];

/** Removed from the system (gift cards / store credit vouchers): never shown. */
export const HIDDEN_METHODS: PaymentMethod[] = ['gift_card', 'store_credit'];

export const isLiveMethod = (m: PaymentMethod) => LIVE_METHODS.includes(m);
