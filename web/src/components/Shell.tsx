import type { ReactNode } from "react";
import { PRODUCT_NAME } from "@brand";

/** The mark: one stroke that starts jagged in ink (the practice scammer) and ends as a calm teal wave (the coach). */
export function Mark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 40 24" aria-hidden="true" focusable="false">
      <path d="M2 12 L6 6 L9 17 L12 8 L15 15 L18 12" className="mark__scam" />
      <circle cx="20" cy="12" r="2.4" className="mark__dot" />
      <path d="M22 12 C24.5 6.5 27.5 6.5 30 12 C32.5 17.5 35.5 17.5 38 12" className="mark__coach" />
    </svg>
  );
}

/** Home's sections; on the other pages the same links lead back to them. */
const LINKS = [
  { href: "#try", label: "Try it" },
  { href: "#hood", label: "How it works" },
  { href: "#rules", label: "Safety" },
  { href: "#faq", label: "Questions" },
] as const;

export function Header({ current }: { current?: "home" | "signup" }) {
  const base = current === "home" ? "" : "/";
  return (
    <div className="nav-wrap">
      <header className="nav">
        <a className="wordmark" href="/" aria-label={`${PRODUCT_NAME}, home`}>
          <Mark className="wordmark__mark" />
          <span className="wordmark__name">{PRODUCT_NAME}</span>
        </a>
        <nav aria-label="Main" className="nav__main">
          <ul className="nav__links">
            {LINKS.map((l) => (
              <li key={l.href}><a href={`${base}${l.href}`}>{l.label}</a></li>
            ))}
          </ul>
          <a href="/sign-up" className="button button--primary button--small nav__cta" aria-current={current === "signup" ? "page" : undefined}>
            Sign up<span className="nav__cta-more"> a parent</span>
          </a>
        </nav>
      </header>
    </div>
  );
}

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="frame site-footer__grid">
        <p className="site-footer__brand">
          <Mark className="site-footer__mark" />
          {PRODUCT_NAME}
        </p>
        <div className="site-footer__body">
          <p>Twilio Voice AI Hackathon, Track 2. MIT licence. A teaching drill, not a security product; tied to no bank or police.</p>
          <ul className="site-footer__facts">
            <li>No accounts, no email, no text messages</li>
            <li>No trackers, no cookies</li>
            <li>Made-up organisations only</li>
          </ul>
          <p className="site-footer__sources">
            Sources: US FTC, Protecting Older Consumers (Dec 2025); Scheibe et al., Stanford Center on Longevity with AARP (2014).
          </p>
        </div>
      </div>
    </footer>
  );
}

/** `tall`: pages whose content arrives after the first paint keep the footer below the fold, so nothing in view moves. */
export function Page({ children, current, busy, tall }: { children: ReactNode; current?: "home" | "signup"; busy?: boolean; tall?: boolean }) {
  return (
    <>
      <a className="skip-link" href="#main">Skip to content</a>
      <Header current={current} />
      <main id="main" tabIndex={-1} aria-busy={busy || undefined} className={tall ? "main--tall" : undefined}>
        {children}
      </main>
      <Footer />
    </>
  );
}
