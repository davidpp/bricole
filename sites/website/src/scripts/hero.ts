import { animate, type JSAnimation } from "animejs/animation";
import { stagger } from "animejs/utils";
import { order, rows, type Group } from "../components/hero-story";

// The hero story, played once when the stage comes into view: Sam builds Larkspur's board,
// Lena asks on a row, Jonas's agent updates it, and Lena shares a view-only copy with Larkspur.
// HeroStage.astro's markup is the last frame, and every frame is a set of flags on .stage that its
// CSS draws. This script sets the flags in order and adds the motion between them: typing, ticks,
// rows that move to their new group, and Larkspur's window lifting out of the team's board.
// Readers who prefer reduced motion keep the last frame, and the steps still show each frame.
const root = document.documentElement;
const stage = document.querySelector<HTMLElement>(".hero .stage");
const rail = document.querySelector<HTMLElement>(".hero [data-rail]");

if (stage && rail) {
  const $ = <T extends Element = HTMLElement>(selector: string) => stage.querySelector<T>(selector)!;
  const $$ = <T extends Element = HTMLElement>(selector: string) => [...stage.querySelectorAll<T>(selector)];
  const board = $(".board");
  const client = $(".client");
  const clientWindow = $(".client-window");
  const goes = [...rail.querySelectorAll<HTMLButtonElement>("[data-go]")];
  const control = rail.querySelector<HTMLButtonElement>("[data-control]")!;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  // The board's rows by key; Monday's invite exists only once Jonas's agent adds it.
  const rowEl = new Map($$(".board .row").map((row) => [row.dataset.key!, row]));
  const lists = new Map($$(".board .group").map((group) => [group.dataset.group as Group, group.querySelector("ul")!]));
  const sso = rowEl.get("sso")!;
  const dots = $(".share .dots");
  const secret = dots.textContent!;
  const invite = rowEl.get("invite")!;

  const terms = {
    sam: { prompt: $(".term-sam .prompt"), typed: $(".term-sam .typed"), ticks: $$(".term-sam .ticks li") },
    jonas: { prompt: $(".term-jonas .prompt"), typed: $(".term-jonas .typed"), ticks: $$(".term-jonas .ticks li") },
  };

  const flags = ["data-s1", "data-s2", "data-s3", "data-s4", "data-built", "data-reply", "data-share", "data-client", "data-ring"];
  const flagsAt = (step: number) => [
    ...["data-s1", "data-s2", "data-s3", "data-s4"].slice(0, step),
    ...(step >= 1 ? ["data-built"] : []),
    ...(step >= 3 ? ["data-reply"] : []),
    ...(step >= 4 ? ["data-share", "data-client", "data-ring"] : []),
  ];

  // Every animation and pause goes through play(), so pausing the story pauses all of it.
  const running = new Set<JSAnimation>();
  let generation = 0;
  let paused = false;
  let auto = false;
  // Once the reader asks for reduced motion mid-visit, the story stays still for the rest of it.
  let still = false;
  const play = (target: object | object[], params: Record<string, unknown>) =>
    new Promise<void>((resolve) => {
      const animation = animate(target as HTMLElement, { ...params, onComplete: () => (running.delete(animation), resolve()) });
      running.add(animation);
      if (paused || auto) animation.pause();
    });
  const wait = (duration: number) => play({ t: 0 }, { t: 1, duration, ease: "linear" });

  class Cancelled extends Error {}
  const check = (mine: number) => {
    if (mine !== generation) throw new Cancelled();
  };

  function placeRows(updated: boolean) {
    for (const group of ["progress", "todo", "done"] as Group[]) {
      const list = lists.get(group)!;
      for (const key of order[group]) {
        const row = rows.find((r) => r.key === key)!;
        const at = updated ? row.after : row.before;
        if (at === group) list.append(rowEl.get(key)!);
      }
    }
    if (!updated) invite.remove();
  }

  function markRail(step: number) {
    goes.forEach((button, i) => {
      button.toggleAttribute("data-past", i + 1 < step);
      if (i + 1 === step) button.setAttribute("aria-current", "step");
      else button.removeAttribute("aria-current");
    });
  }

  // Draws a step's last frame at once: flags, rows, terminals and the rail.
  function render(step: number) {
    for (const animation of running) animation.revert();
    running.clear();
    stage!.removeAttribute("data-anim");
    for (const flag of flags) stage!.toggleAttribute(flag, flagsAt(step).includes(flag));
    stage!.dataset.step = String(step);
    placeRows(step >= 3);
    sso.toggleAttribute("data-marked", step === 2);
    for (const element of $$("[style]")) element.removeAttribute("style");
    dots.textContent = secret;
    for (const [name, term] of Object.entries(terms)) {
      const done = step >= (name === "sam" ? 1 : 3);
      term.typed.textContent = done ? term.typed.dataset.text! : "";
      term.prompt.removeAttribute("data-typing");
      for (const tick of term.ticks) {
        tick.toggleAttribute("data-done", done);
        tick.removeAttribute("data-running");
      }
    }
    markRail(step);
  }

  async function type(term: (typeof terms)["sam"], mine: number) {
    const text = term.typed.dataset.text!;
    const count = { n: 0 };
    term.prompt.setAttribute("data-typing", "");
    await play(count, {
      n: text.length,
      duration: text.length * 15,
      ease: "linear",
      onUpdate: () => (term.typed.textContent = text.slice(0, Math.round(count.n))),
    });
    check(mine);
    term.prompt.removeAttribute("data-typing");
  }

  async function tick(item: HTMLElement, duration: number, mine: number) {
    item.setAttribute("data-running", "");
    await wait(duration);
    check(mine);
    item.removeAttribute("data-running");
    item.setAttribute("data-done", "");
  }

  // An element whose entrance waits for a delay starts hidden, so it never shows before it arrives.
  const hide = (...elements: HTMLElement[]) => elements.forEach((element) => (element.style.opacity = "0"));

  const drop = { opacity: [0, 1], translateY: [8, 0], duration: 420, ease: "out(3)" };

  // (1) Sam asks Claude Code; the board fills from the template, is published and shared.
  async function stepOne(mine: number) {
    stage!.setAttribute("data-s1", "");
    await wait(420);
    check(mine);
    await type(terms.sam, mine);
    const [template, published, shared] = terms.sam.ticks;
    await tick(template, 420, mine);
    const reveal = [...$$(".board .group-label"), ...$$(".board .row")].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    hide(...reveal, $(".board .rev"), ...$$(".board [data-joins]"));
    stage!.setAttribute("data-built", "");
    void play(reveal, { ...drop, delay: stagger(55) });
    await wait(380);
    check(mine);
    await tick(published, 320, mine);
    void play($(".board .rev"), { opacity: [0, 1], scale: [0.6, 1], duration: 420, ease: "out(4)" });
    await tick(shared, 360, mine);
    await play($$(".board [data-joins]"), { opacity: [0, 1], translateX: [-10, 0], duration: 420, delay: stagger(90), ease: "out(3)" });
    check(mine);
    await wait(900);
    check(mine);
  }

  // (2) Lena asks on the single sign-on row: the row is marked, then her comment lands beside it.
  async function stepTwo(mine: number) {
    sso.setAttribute("data-marked", "");
    await wait(380);
    check(mine);
    stage!.setAttribute("data-s2", "");
    stage!.dataset.step = "2";
    await wait(2300);
    check(mine);
  }

  // (3) Jonas asks Codex; its calls run, the board's rows move to where they now belong, and the
  // reply resolves Lena's thread. The board is still r1: this is a data write, not a publish.
  async function stepThree(mine: number) {
    stage!.setAttribute("data-s3", "");
    stage!.dataset.step = "3";
    await wait(460);
    check(mine);
    await type(terms.jonas, mine);
    const [read, comments, upsert, reply] = terms.jonas.ticks;
    await tick(read, 360, mine);
    await tick(comments, 320, mine);
    await tick(upsert, 520, mine);
    moveRows();
    await wait(900);
    check(mine);
    reply.setAttribute("data-running", "");
    await wait(320);
    check(mine);
    reply.removeAttribute("data-running");
    reply.setAttribute("data-done", "");
    stage!.setAttribute("data-reply", "");
    await wait(2200);
    check(mine);
  }

  function moveRows() {
    const moving = [...$$(".board .row"), ...$$(".board .group-label")];
    const first = new Map(moving.map((element) => [element, element.getBoundingClientRect().top]));
    sso.removeAttribute("data-marked");
    placeRows(true);
    for (const element of [...$$(".board .row"), ...$$(".board .group-label")]) {
      const from = first.get(element);
      if (from === undefined) continue;
      const delta = from - element.getBoundingClientRect().top;
      if (delta) void play(element, { translateY: [delta, 0], duration: 760, ease: "inOut(3)" });
    }
    sso.style.zIndex = "1";
    hide(invite, $(".board .row[data-key='sso'] .row-note"));
    // The moving row is opaque on its way, so it slides over its neighbours instead of through them.
    void play(sso, { backgroundColor: ["rgba(232, 240, 235, 1)", "rgba(232, 240, 235, 0)"], duration: 1800, ease: "in(2)" });
    void play($(".board .row[data-key='sso'] .row-note"), { opacity: [0, 1], duration: 400, delay: 560, ease: "out(2)" });
    void play(invite, { opacity: [0, 1], backgroundColor: ["rgba(23, 97, 63, 0.14)", "rgba(23, 97, 63, 0)"], duration: 1600, delay: 240, ease: "out(2)" });
  }

  // (4) The team's cards clear and the board steps back with its Share popover; Larkspur's view
  // lifts out of the board, and the pen rings the row Jonas's agent just closed.
  async function stepFour(mine: number) {
    stage!.setAttribute("data-s4", "");
    stage!.dataset.step = "4";
    await wait(560);
    check(mine);
    stage!.setAttribute("data-share", "");
    // On a phone the tray shows no popover, so Larkspur's view follows the board straight away.
    if (getComputedStyle($(".share")).display === "none") {
      liftClient();
      await wait(1100);
      check(mine);
      return ring(mine);
    }
    $(".share .switch i").style.transform = "translateX(-12px)";
    $(".share .switch").style.backgroundColor = "rgb(207, 209, 214)";
    void play($(".share .switch i"), { translateX: [-12, 0], duration: 320, delay: 260, ease: "out(3)" });
    void play($(".share .switch"), { backgroundColor: ["rgba(207, 209, 214, 1)", "rgba(23, 97, 63, 1)"], duration: 320, delay: 260, ease: "out(2)" });
    const count = { n: 0 };
    dots.textContent = "";
    await wait(560);
    check(mine);
    await play(count, { n: secret.length, duration: 420, ease: "linear", onUpdate: () => (dots.textContent = secret.slice(0, Math.round(count.n))) });
    check(mine);
    await wait(360);
    check(mine);
    liftClient();
    await wait(1100);
    check(mine);
    await ring(mine);
  }

  async function ring(mine: number) {
    stage!.setAttribute("data-ring", "");
    await play($(".row-ring path"), { strokeDashoffset: [1, 0], duration: 760, ease: "inOut(2)" });
    check(mine);
  }

  // Larkspur's window starts as the board itself and lifts forward to its own place.
  function liftClient() {
    const from = board.getBoundingClientRect();
    stage!.setAttribute("data-client", "");
    const to = clientWindow.getBoundingClientRect();
    client.style.transition = "none";
    void play(client, {
      translateX: [from.left - to.left, 0],
      translateY: [from.top - to.top, 0],
      scale: [from.width / to.width, 1],
      opacity: { from: 0, to: 1, duration: 260, ease: "out(2)" },
      duration: 980,
      ease: "out(4)",
    });
    hide($(".client-tag"));
    void play($(".client-tag"), { opacity: [0, 1], translateY: [6, 0], duration: 360, delay: 820, ease: "out(3)" });
  }

  const chapters = [stepOne, stepTwo, stepThree, stepFour];

  function setControl(state: "playing" | "paused" | "ended") {
    control.dataset.state = state;
    control.setAttribute("aria-label", state === "playing" ? "Pause the story" : state === "paused" ? "Play the story" : "Replay the story");
  }

  // Plays from step `from` to the end, from the frame before it.
  // An explicit play clears a manual pause; the first run on scroll keeps one.
  async function run(from: number, fresh = true) {
    const mine = ++generation;
    if (fresh) paused = false;
    stage!.toggleAttribute("data-hold", paused);
    render(from - 1);
    // The previous frame is drawn before transitions switch on, so nothing animates into it.
    stage!.getBoundingClientRect();
    stage!.setAttribute("data-anim", "");
    setControl(paused ? "paused" : "playing");
    try {
      for (let step = from; step <= 4; step += 1) {
        markRail(step);
        await chapters[step - 1]!(mine);
      }
      setControl("ended");
    } catch (error) {
      if (!(error instanceof Cancelled)) throw error;
    }
  }

  function hold(on: boolean) {
    auto = on;
    stage!.toggleAttribute("data-hold", on || paused);
    for (const animation of running) {
      if (on || paused) animation.pause();
      else animation.resume();
    }
  }

  let started = false;
  let visible = false;
  const sync = () => {
    const away = !visible || document.hidden;
    if (still) return;
    if (!started && !away) {
      started = true;
      auto = false;
      void run(1, false);
      return;
    }
    hold(away);
  };

  function settle() {
    still = true;
    generation += 1;
    render(4);
    control.hidden = true;
  }

  goes.forEach((button, i) =>
    button.addEventListener("click", () => {
      if (still || reduced.matches || !root.hasAttribute("data-motion")) {
        render(i + 1);
        return;
      }
      started = true;
      void run(i + 1);
    }),
  );
  control.addEventListener("click", () => {
    if (control.dataset.state === "ended") {
      void run(1);
      return;
    }
    paused = !paused;
    setControl(paused ? "paused" : "playing");
    hold(auto);
  });

  if (root.hasAttribute("data-motion") && !reduced.matches) {
    root.setAttribute("data-hero", "");
    render(0);
    stage.setAttribute("data-ready", "");
    control.hidden = false;
    setControl("playing");
    new IntersectionObserver(
      ([entry]) => {
        visible = entry!.isIntersecting && entry!.intersectionRatio >= 0.4;
        sync();
      },
      { threshold: 0.4 },
    ).observe(stage);
    document.addEventListener("visibilitychange", sync);
    reduced.addEventListener("change", () => reduced.matches && settle());
  } else {
    markRail(4);
  }
}
