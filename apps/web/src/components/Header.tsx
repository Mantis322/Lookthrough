import { useEffect, useState } from "react";
import { shorten } from "../lib/text";
import { useWallet } from "../wallet";

const links = [
  ["distributions", "Payouts"],
  ["collect", "Collect"],
  ["issue", "Issue"],
  ["attest", "Attest"],
  ["sandbox", "Sandbox"],
  ["how", "How it works"],
] as const;

export function Header({ page }: { page: string }) {
  const { signer, open } = useWallet();
  const [menu, setMenu] = useState(false);
  useEffect(() => setMenu(false), [page]);
  return (
    <header className="shell">
      <a className="brand" href="#/">
        <svg viewBox="0 0 16 20" aria-hidden="true">
          <rect width="9" height="9" rx="1" fill="var(--wallet)" />
          <rect y="11" width="9" height="9" rx="1" fill="var(--lending)" />
          <path d="M14 0v20" stroke="var(--ink)" strokeWidth="2" />
        </svg>
        Lookthrough
      </a>
      <div className={menu ? "menu menu-open" : "menu"} id="menu">
        <nav aria-label="Main">
          {links.map(([path, name]) => (
            <a key={path} href={`#/${path}`} aria-current={page === path ? "page" : undefined}>
              {name}
            </a>
          ))}
        </nav>
        <ThemeToggle />
      </div>
      <button type="button" className="button-quiet account" onClick={open}>
        {signer ? <span aria-label={`Account ${signer.address}`}>{shorten(signer.address)}</span> : "Connect"}
      </button>
      <button type="button" className="button-quiet menu-button" aria-expanded={menu} aria-controls="menu" onClick={() => setMenu(!menu)}>
        Menu
      </button>
    </header>
  );
}

function ThemeToggle() {
  const [dark, setDark] = useState(() => {
    const chosen = document.documentElement.dataset.theme;
    return chosen ? chosen === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  });
  return (
    <button
      type="button"
      className="theme"
      onClick={() => {
        const theme = dark ? "light" : "dark";
        document.documentElement.dataset.theme = theme;
        try {
          localStorage.setItem("theme", theme);
        } catch {
          // storage can be blocked; the choice then lasts for this visit
        }
        setDark(!dark);
      }}
    >
      {dark ? "Light theme" : "Dark theme"}
    </button>
  );
}
