import { AlbedoModule } from "@creit.tech/stellar-wallets-kit/modules/albedo";
import { BitgetModule } from "@creit.tech/stellar-wallets-kit/modules/bitget";
import { CactusLinkModule } from "@creit.tech/stellar-wallets-kit/modules/cactuslink";
import { DcentModule } from "@creit.tech/stellar-wallets-kit/modules/dcent";
import { FordefiModule } from "@creit.tech/stellar-wallets-kit/modules/fordefi";
import { GhostsigModule } from "@creit.tech/stellar-wallets-kit/modules/ghostsig";
import { HanaModule } from "@creit.tech/stellar-wallets-kit/modules/hana";
import { KleverModule } from "@creit.tech/stellar-wallets-kit/modules/klever";
import { MetaMaskModule } from "@creit.tech/stellar-wallets-kit/modules/metamask";
import { OneKeyModule } from "@creit.tech/stellar-wallets-kit/modules/onekey";
import { RabetModule } from "@creit.tech/stellar-wallets-kit/modules/rabet";
import { ScopulyModule } from "@creit.tech/stellar-wallets-kit/modules/scopuly";
import { VarialModule } from "@creit.tech/stellar-wallets-kit/modules/varial";
import { xBullModule } from "@creit.tech/stellar-wallets-kit/modules/xbull";

// The kit's defaultModules also bundles LOBSTR's GPL-3.0 package, so the other wallets are listed here.
export const walletModules = () => [
  new AlbedoModule(),
  new VarialModule(),
  new FordefiModule(),
  new RabetModule(),
  new xBullModule(),
  new HanaModule(),
  new KleverModule(),
  new OneKeyModule(),
  new BitgetModule(),
  new CactusLinkModule(),
  new DcentModule(),
  new ScopulyModule(),
  new MetaMaskModule(),
  new GhostsigModule(),
];
