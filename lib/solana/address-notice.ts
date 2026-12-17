// Warning text of the wallet page for an address that is not a personal wallet (B9 #4). Pure and isomorphic (the
// page builds it from the classification of lib/solana/account-kind.ts, which is server-only because it reads the RPC).
import type { AddressInfo, AddressKind } from "./account-kind";

/** A wallet read goes on as usual for these two kinds; for the others the page warns first. */
export function isPersonalWalletKind(info: AddressInfo | null): boolean {
  return info === null || info.kind === "wallet" || info.kind === "unfunded";
}

export interface AddressNotice {
  kind: Exclude<AddressKind, "wallet" | "unfunded">;
  title: string;
  text: string;
  /** For a token account: the wallet that owns it, offered as "use that wallet". */
  suggestedOwner: string | null;
  /** The balances shown are the inventory of this account, not the holdings of a person. */
  inventory: boolean;
}

/** The warning to show above the panel, or null for a personal wallet (or an address that could not be classified). */
export function addressNotice(info: AddressInfo | null): AddressNotice | null {
  if (!info || isPersonalWalletKind(info)) return null;
  const owner = info.ownerLabel ?? (info.owner ? `program ${info.owner.slice(0, 4)}…${info.owner.slice(-4)}` : null);
  const paste = "Paste a personal wallet to see its own Monday-gap risk.";
  switch (info.kind) {
    case "program":
      return {
        kind: "program",
        title: "This address is a program, not a personal wallet",
        text: `It is an executable program${info.ownerLabel ? ` (${info.ownerLabel})` : ""}: it holds no tokens of its own. ${paste}`,
        suggestedOwner: null,
        inventory: false,
      };
    case "token_account":
      return {
        kind: "token_account",
        title: "This address is a token account, not a wallet",
        text: `A token account holds one token and belongs to a wallet${info.tokenOwner ? ", offered below" : ""}. ${paste}`,
        suggestedOwner: info.tokenOwner,
        inventory: false,
      };
    case "mint":
      return {
        kind: "mint",
        title: "This address is a token mint, not a wallet",
        text: `A mint is the token itself, not an account that holds it. ${paste}`,
        suggestedOwner: null,
        inventory: false,
      };
    default: {
      const what = info.pool
        ? `the ${info.pool.name} pool${info.ownerLabel ? ` on ${info.ownerLabel}` : ""}`
        : owner
          ? `an account owned by ${owner} (a pool or the state of a protocol, not a person)`
          : "an account owned by a program";
      return {
        kind: "program_account",
        title: "This address is a program account, not a personal wallet",
        text:
          `It is ${what}. The balances below are the account's inventory, not a person's holdings: they change with every swap ` +
          `and the statistics were not made for them. ${paste}`,
        suggestedOwner: null,
        inventory: true,
      };
    }
  }
}
