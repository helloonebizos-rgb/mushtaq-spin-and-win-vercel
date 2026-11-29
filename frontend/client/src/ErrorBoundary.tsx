import { Component, type ReactNode } from "react";

// Last line of defence: if anything in the page throws while rendering
// (a bad image, a blocked browser API inside the Shopify iframe, a
// surprise runtime error), the player must NEVER see a blank page.
// This boundary catches the error and shows a friendly Mushtaq & Sons
// message with a working "Try Again" button that reloads the game.

interface Props {
  children: ReactNode;
}

interface State {
  failed: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    // Keep a trace for debugging; never rethrow — the fallback below
    // replaces the crashed tree.
    console.error("Spin & Win recovered from a page error:", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        className="flex min-h-screen items-center justify-center px-4 text-center"
        style={{ background: "#0d0b08", color: "#f7f1de" }}
        role="alert"
      >
        <div className="w-full max-w-md rounded-2xl border border-[#3a2f1f] bg-[#171310] p-6">
          <p className="text-4xl" aria-hidden>
            🎰
          </p>
          <h1
            className="mt-3 text-2xl font-black"
            style={{ fontFamily: "Georgia, serif", color: "#f0cd55" }}
          >
            Mushtaq &amp; Sons — Spin &amp; Win
          </h1>
          <p className="mt-3 text-sm leading-relaxed" style={{ color: "#b8ab90" }}>
            Something went wrong while loading the game. Your payment and
            your details are safe — nothing is lost. Please tap Try Again;
            if your payment was submitted, it will still be checked and
            your spin will unlock as soon as it is verified.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 w-full rounded-xl py-3 text-base font-black text-black"
            style={{ background: "linear-gradient(180deg,#f0cd55,#c9a227)" }}
          >
            TRY AGAIN
          </button>
          <p className="mt-3 text-xs" style={{ color: "#b8ab90" }}>
            Still not loading? Check your internet connection and open the
            page once more.
          </p>
        </div>
      </div>
    );
  }
}
