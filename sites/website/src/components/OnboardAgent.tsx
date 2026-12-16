import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { harnesses } from "./harness-icons";

// `ink` is the hero's primary pill: ink ground, the harness marks in paper behind a hairline.
type Props = { compact?: boolean; tone?: "ink" };

const promptId = "setup-prompt";

// Every pill copies the one prompt the close shows, so what is pasted is what can be read.
function readPrompt() {
  return document.getElementById(promptId)?.innerText.trim() ?? "";
}

function HarnessMarks({ compact }: Pick<Props, "compact">) {
  return (
    <span className={`pill-marks items-center gap-1.5 ${compact ? "hidden md:inline-flex" : "inline-flex"}`} aria-hidden="true">
      {harnesses.map((harness) => (
        <svg key={harness.name} viewBox="0 0 24 24" className="pill-mark" fill={harness.color ?? "currentColor"}>
          <title>{harness.name}</title>
          <path d={harness.path} />
        </svg>
      ))}
      <svg viewBox="0 0 24 24" className="pill-check">
        <path pathLength="1" d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
    </span>
  );
}

export default function OnboardAgent({ compact, tone }: Props) {
  const label = compact ? "Deploy Bricole" : "Deploy Bricole to your Cloudflare";
  const pill = `pill ${compact ? "pill-compact" : ""} ${tone === "ink" ? "pill-ink" : ""}`;
  // The server renders a link to the prompt; the pill becomes a button once the page can run it.
  const [ready, setReady] = useState(false);
  const [prompt, setPrompt] = useState("");
  useEffect(() => setReady(true), []);
  // The marks give way to a check while the copy is fresh.
  // Holds the time of the last copy, so a second copy restarts the moment.
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(0), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    const text = readPrompt();
    setPrompt(text);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(Date.now());
      toast.success("Copied. Paste it into your agent.");
    } catch {
      toast.error("Couldn’t copy. The prompt is below the button: select it and press ⌘C or Ctrl+C.");
    }
  }

  if (!ready) {
    return (
      <a className={pill} href={`#${promptId}`}>
        {label}
        <HarnessMarks compact={compact} />
      </a>
    );
  }

  return (
    <Popover>
      <PopoverTrigger className={pill} onClick={copy} data-copied={copied ? "" : undefined}>
        {label}
        <HarnessMarks compact={compact} />
      </PopoverTrigger>
      <PopoverContent align={compact ? "end" : tone === "ink" ? "center" : "start"} sideOffset={8} className="onboard-popover bg-paper/80! backdrop-blur-lg backdrop-saturate-150">
        <p className="m-0 font-mono text-xs text-ink-2">Agent setup prompt</p>
        <p className="m-0 font-mono text-[0.8125rem] leading-relaxed text-ink select-all">{prompt}</p>
        <a className="link text-sm font-medium" href="setup.md">
          Read the setup guide
        </a>
      </PopoverContent>
    </Popover>
  );
}
