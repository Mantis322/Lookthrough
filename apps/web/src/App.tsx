import { Component, lazy, Suspense, useEffect, useRef, type ReactNode } from "react";
import { Header } from "./components/Header";
import { Loading, Notice } from "./components/bits";
import { Home } from "./pages/Home";
import { parseId, useLocation, type Location } from "./router";

const Distributions = lazy(() => import("./pages/Distributions"));
const Distribution = lazy(() => import("./pages/Distribution"));
const Collect = lazy(() => import("./pages/Collect"));
const Issue = lazy(() => import("./pages/Issue"));
const Attest = lazy(() => import("./pages/Attest"));
const Sandbox = lazy(() => import("./pages/Sandbox"));
const How = lazy(() => import("./pages/How"));

function route({ segments, query }: Location): [title: string, page: ReactNode] {
  const [first = "", second] = segments;
  if (segments.length === 0) return ["Dividends that reach the owners", <Home />];
  if (first === "d") {
    const id = parseId(second);
    if (id !== undefined && segments.length === 2) return [`Payout ${id}`, <Distribution key={String(id)} id={id} />];
  } else if (segments.length === 1) {
    if (first === "distributions") return ["Payouts", <Distributions />];
    if (first === "collect") {
      const payout = parseId(query.get("payout"));
      // the key drops one form's results when the other is asked for
      return ["Collect", <Collect key={String(payout)} payout={payout} initial={query.get("address") ?? ""} />];
    }
    if (first === "issue") return ["Issue a payout", <Issue id={parseId(query.get("id"))} asset={query.get("asset") ?? ""} payout={query.get("payout") ?? ""} />];
    if (first === "attest") return ["Attest", <Attest initial={query.get("id") ?? ""} />];
    if (first === "sandbox") return ["Sandbox", <Sandbox />];
    if (first === "how") return ["How it works", <How />];
  }
  return [
    "Page not found",
    <>
      <h1>There is no page here</h1>
      <p>
        Go to the <a href="#/">overview</a> or the <a href="#/distributions">list of payouts</a>.
      </p>
    </>,
  ];
}

/** A failed chunk load or a bug must not leave a blank page. */
class Boundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <Notice tone="error" title="This page stopped working">
        <p>{this.state.error.message} Reload the page to try again.</p>
      </Notice>
    );
  }
}

export function App() {
  const location = useLocation();
  const page = location.segments[0] ?? "";
  const path = location.segments.join("/");
  const [title, content] = route(location);
  const main = useRef<HTMLElement>(null);
  const previous = useRef(path);

  useEffect(() => {
    document.title = `${title} | Lookthrough`;
  }, [title]);
  useEffect(() => {
    if (previous.current === path) return;
    previous.current = path;
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, [path]);

  return (
    <>
      <a
        className="skip"
        href="#main"
        onClick={(e) => {
          // the hash belongs to the router
          e.preventDefault();
          main.current?.focus();
        }}
      >
        Skip to content
      </a>
      <Header page={page} />
      <main className="shell" id="main" ref={main} tabIndex={-1} style={{ outline: "none" }}>
        <Boundary key={path}>
          <Suspense fallback={<Loading>Loading the page</Loading>}>{content}</Suspense>
        </Boundary>
      </main>
      <footer>
        <div className="shell">
          <p>
            Lookthrough runs on Stellar testnet only. The contracts are unaudited: do not use them with money that matters. Read the{" "}
            <a href="#/how">mechanism, trust model and limits</a>.
          </p>
        </div>
      </footer>
    </>
  );
}
