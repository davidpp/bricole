import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import wordmark from "../../../website/public/assets/wordmark.svg?url";
import { appName, docsRoute } from "./shared";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      url: `${docsRoute}/`,
      title: (
        <>
          <img className="brand-wordmark" src={wordmark} alt={appName} width="85" height="24" />
          <span className="brand-section">Docs</span>
        </>
      ),
    },
  };
}
