import { z } from "zod";

const field = z.string().trim().min(1);

const DonationWalletSchema = z.object({
  address: field,
  network: field,
  token: field,
});

/** The public wallet the support page asks visitors to donate to. */
export type DonationWallet = z.infer<typeof DonationWalletSchema>;

/**
 * The wallet is shown only when the address, network and token are all set:
 * an address without its network invites a transfer on the wrong chain.
 */
export function parseDonationWallet(
  env: Partial<Record<keyof DonationWallet, string>>,
): DonationWallet | null {
  const parsed = DonationWalletSchema.safeParse(env);
  return parsed.success ? parsed.data : null;
}

export const donationWallet = parseDonationWallet({
  address: process.env.NEXT_PUBLIC_DONATION_WALLET_ADDRESS,
  network: process.env.NEXT_PUBLIC_DONATION_WALLET_NETWORK,
  token: process.env.NEXT_PUBLIC_DONATION_WALLET_TOKEN,
});
