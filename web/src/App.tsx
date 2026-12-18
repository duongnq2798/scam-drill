import { CallLine } from "./components/CallLine";
import { Page } from "./components/Shell";
import { Family } from "./pages/Family";
import { Home } from "./pages/Home";
import { JudgeRun } from "./pages/JudgeRun";
import { SignUp } from "./pages/SignUp";
import { useEffect } from "react";
import { routeOf, takeFocusRequest, usePath } from "./lib/router";
import { useTitle } from "./lib/use-title";

export function App() {
  const path = usePath();
  const route = routeOf(path);
  useEffect(() => {
    if (!takeFocusRequest()) return;
    const h1 = document.querySelector<HTMLElement>("main h1");
    if (!h1) return;
    if (!h1.hasAttribute("tabindex")) h1.setAttribute("tabindex", "-1");
    h1.focus();
  }, [path]);
  switch (route.page) {
    case "home":
      return <Home />;
    case "signup":
      return <SignUp />;
    case "family":
      return <Family key={route.token} token={route.token} />;
    case "judge":
      return <JudgeRun key={route.runId} runId={route.runId} />;
    case "not_found":
      return <NotFound />;
  }
}

function NotFound() {
  useTitle("Page not found");
  return (
    <Page>
      <div className="frame narrow state-page">
        <CallLine state="unknown" size="md" />
        <h1 className="h1">This page doesn’t exist</h1>
        <p className="lead">The link may be incomplete or out of date.</p>
        <a className="button button--primary" href="/">Go to the home page</a>
      </div>
    </Page>
  );
}
