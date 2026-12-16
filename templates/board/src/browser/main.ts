// The board's page: every item in one table, grouped by status, with a filter. It reads and writes
// only through its own server's routes, so the server decides every change; the viewer snapshot
// only decides what to show. People come from the platform, live notices from the items channel.
import { connect, type BrowserBricole, type Member } from "@bricole/sdk/browser";
import { isStatus, type Item, mayMove, type Status, type VisitorItem } from "../items";

const element = <T extends HTMLElement>(id: string): T => {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`index.html lacks #${id}`);
  return found as T;
};

const ui = {
  title: element<HTMLHeadingElement>("title"),
  summary: element<HTMLParagraphElement>("summary"),
  who: element<HTMLParagraphElement>("who"),
  filter: element<HTMLFieldSetElement>("filter"),
  items: element<HTMLTableElement>("items"),
  loading: element<HTMLParagraphElement>("loading"),
  empty: element<HTMLParagraphElement>("empty"),
  add: element<HTMLFormElement>("add"),
  status: element<HTMLParagraphElement>("status"),
  published: element<HTMLDivElement>("published"),
  reload: element<HTMLButtonElement>("reload"),
};

/** The groups in the order a reader scans them: what needs help first, what is finished last. */
const groups: readonly Status[] = ["blocked", "in-progress", "todo", "done"];
const label: Record<Status, string> = {
  todo: "To do",
  "in-progress": "In progress",
  blocked: "Blocked",
  done: "Done",
};

/** A view's path, as comments record it: relative to the artifact's origin. */
const viewPath = (filter: Filter) => (filter === "all" ? "/" : `/?status=${filter}`);

type Filter = Status | "all";
function filterOf(search: string): Filter {
  const asked = new URLSearchParams(search).get("status");
  return isStatus(asked) ? asked : "all";
}
const filterFromLocation = () => filterOf(location.search);

type ApiError = { error?: string; message?: string };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { accept: "application/json", "content-type": "application/json" },
  });
  const body: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const { message } = body as ApiError;
    throw new Error(message ?? "The board did not answer. Try again in a moment.");
  }
  return body as T;
}

function say(message: string, tone: "info" | "error" = "info") {
  ui.status.textContent = message;
  ui.status.dataset["tone"] = tone;
}

function keyFor(title: string): string {
  const slug = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const suffix = crypto.getRandomValues(new Uint32Array(1))[0]?.toString(36) ?? "0";
  return `${slug === "" ? "item" : slug}-${suffix}`;
}

const svgNs = "http://www.w3.org/2000/svg";
function icon(paths: readonly string[], className = "icon"): SVGSVGElement {
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className);
  for (const d of paths) {
    const shape = document.createElementNS(svgNs, "path");
    shape.setAttribute("d", d);
    svg.append(shape);
  }
  return svg;
}
const speech = [
  "M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7.5L4.5 14v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z",
];

/** A status's mark: one shape per status, so the chip reads without its colour. */
const mark: Record<Status, readonly string[]> = {
  todo: ["M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11Z"],
  "in-progress": ["M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11Z", "M8 4.5v7a3.5 3.5 0 0 0 0-7Z"],
  blocked: ["M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11Z", "M5.5 8h5"],
  done: ["M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11Z", "m5.6 8.2 1.7 1.7 3.2-3.5"],
};

function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  made.className = className;
  if (text !== undefined) made.textContent = text;
  return made;
}

/** Initials for an avatar: the first letters of the first two words of a name. */
function initials(name: string): string {
  const letters = name
    .replace(/\(.*?\)/g, "")
    .trim()
    .split(/[\s@._-]+/)
    .filter((part) => part !== "")
    .slice(0, 2)
    .map((part) => [...part][0]?.toUpperCase() ?? "");
  return letters.join("") || "?";
}

/** A stable hue slot per person, so the same face has the same tint on every row. */
function tint(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return String(hash % 6);
}

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" });
const absolute = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
function ago(iso: string, now: number): string {
  const seconds = Math.round((Date.parse(iso) - now) / 1000);
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ];
  for (const [unit, size] of steps)
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  return "just now";
}

/** What a read answers: a member's items, or a share link's visitor's, which name nobody. */
type Shown = Item | VisitorItem;

/** Every item, following nextCursor to the last page. */
async function load(): Promise<Shown[]> {
  const all: Shown[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const query = cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`;
    const page = await api<{ items: Shown[]; nextCursor?: string }>(`api/items${query}`);
    all.push(...page.items);
    cursor = page.nextCursor;
    // A cursor only moves forward; one seen twice would loop forever, so say so instead.
    if (cursor !== undefined && seen.has(cursor))
      throw new Error("The board answered the same page twice, so the list stopped. Reload.");
    if (cursor !== undefined) seen.add(cursor);
  } while (cursor !== undefined);
  return all;
}

async function start(app: BrowserBricole) {
  const { viewer, artifact, people, live, comments } = app;
  const mayAdd = viewer.can("data.write");
  const mayAll = viewer.can("data.writeAll");
  const mayComment = viewer.can("comments.write");

  document.title = artifact.title;
  ui.title.textContent = artifact.title;
  // Someone who opened a share link reads the board and sees nobody's name.
  const me = viewer.kind === "anonymous" ? null : viewer;
  ui.who.textContent = mayAll
    ? "You can add items and move any of them."
    : mayAdd
      ? "You can add items, and move the ones you own, or added while nobody owns them."
      : me === null
        ? "You're viewing this board from a shared link."
        : "You can read the board. Moving items needs Contributor access.";

  let members: Member[] = [];
  const name = (id: string | null) =>
    id === null
      ? null
      : id === me?.id
        ? `${me.label} (you)`
        : (members.find((member) => member.id === id)?.label ?? "No longer shared");

  let filter = filterFromLocation();
  let shown: Shown[] = [];
  let rendered: Promise<void> = Promise.resolve();
  // Items a move or a live notice just changed: their rows flash once on the next draw.
  let changed = new Set<string>();

  function fillOwners() {
    const select = ui.add.elements.namedItem("owner");
    if (!(select instanceof HTMLSelectElement)) return;
    // Owners are people doing the work, not agents; and a Viewer cannot move an item, so an
    // item is only given to someone who can.
    const assignable = members.filter(
      (member) => member.kind === "person" && member.role !== "viewer",
    );
    select.replaceChildren(
      new Option("No owner", ""),
      ...assignable.map((member) => new Option(name(member.id) ?? member.label, member.id)),
    );
  }

  function statusCell(item: Shown): HTMLTableCellElement {
    const cell = node("td", "cell-status");
    if (!("owner" in item) || !mayMove(viewer, item)) {
      const chip = node("span", "chip");
      chip.dataset["status"] = item.status;
      chip.append(icon(mark[item.status], "mark"), node("span", "", label[item.status]));
      cell.append(chip);
      return cell;
    }
    const select = node("select", "chip chip-select");
    select.dataset["status"] = item.status;
    select.setAttribute("aria-label", `Status of ${item.title}`);
    select.dataset["focus"] = `${item.key} status`;
    for (const status of groups) {
      const option = new Option(label[status], status, false, status === item.status);
      select.append(option);
    }
    select.addEventListener("change", () => void move(item, select));
    cell.append(icon(mark[item.status], "mark mark-over"), select);
    return cell;
  }

  function ownerCell(item: Shown): HTMLTableCellElement {
    const cell = node("td", "cell-owner");
    // A share link's visitor is told whether someone owns an item, never who.
    if (!("owner" in item) || me === null) {
      const assigned = "owner" in item ? item.owner !== null : item.assigned;
      cell.append(node("span", "nobody", assigned ? "Assigned" : "No owner"));
      return cell;
    }
    const owner = name(item.owner);
    if (owner === null || item.owner === null) {
      cell.append(node("span", "nobody", "No owner"));
      return cell;
    }
    const person = node("span", "person");
    const face = node("span", "avatar", initials(owner));
    face.dataset["tint"] = tint(item.owner);
    face.setAttribute("aria-hidden", "true");
    person.append(face, node("span", "person-name", owner));
    if (item.owner === me.id) person.dataset["mine"] = "";
    cell.append(person);
    return cell;
  }

  function row(item: Shown, now: number): HTMLTableRowElement {
    const tr = node("tr", "item");
    tr.dataset["bricoleEntity"] = item.key;
    tr.dataset["bricoleLabel"] = item.title;
    tr.dataset["status"] = item.status;
    if (changed.has(item.key)) tr.dataset["changed"] = "";

    const title = node("th", "cell-title");
    title.scope = "row";
    title.append(node("span", "title", item.title));
    // Notes are prose a reader can select and comment on, through annotate().
    if (item.note !== null) title.append(node("p", "item-note", item.note));

    const updated = node("td", "cell-updated");
    const time = node("time", "", ago(item.updatedAt, now));
    time.dateTime = item.updatedAt;
    time.title = absolute.format(new Date(item.updatedAt));
    updated.append(time);

    const discuss = node("td", "cell-comment");
    if (mayComment) {
      const button = node("button", "comment");
      button.type = "button";
      button.dataset["focus"] = `${item.key} comment`;
      button.append(icon(speech), node("span", "visually-hidden", `Comment on ${item.title}`));
      button.addEventListener("click", () =>
        comments.propose({ path: viewPath(filter), part: { entity: item.key }, label: item.title }),
      );
      discuss.append(button);
    }

    tr.append(statusCell(item), title, ownerCell(item), updated, discuss);
    return tr;
  }

  // The radios are made once and then updated in place, so a redraw never takes keyboard focus
  // away from the filter while someone arrows through it.
  const filterOptions: Filter[] = ["all", ...groups];
  const counts = new Map<Filter, HTMLSpanElement>();
  const radios = new Map<Filter, HTMLInputElement>();
  for (const value of filterOptions) {
    const option = node("label", "filter-option");
    option.dataset["status"] = value;
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "show";
    radio.value = value;
    radio.addEventListener("change", () => show(value));
    const count = node("span", "count");
    option.append(radio, node("span", "", value === "all" ? "All" : label[value]), count);
    ui.filter.append(option);
    counts.set(value, count);
    radios.set(value, radio);
  }

  function drawFilter(all: readonly Shown[]) {
    const count = (status: Status) => all.filter((item) => item.status === status).length;
    for (const value of filterOptions) {
      const n = value === "all" ? all.length : count(value);
      const shownCount = counts.get(value);
      if (shownCount !== undefined) shownCount.textContent = String(n);
      const radio = radios.get(value);
      if (radio !== undefined) radio.checked = value === filter;
    }
    ui.filter.hidden = all.length === 0;
    const blocked = count("blocked");
    const done = count("done");
    ui.summary.textContent =
      all.length === 0
        ? ""
        : `${done} of ${all.length} done${blocked > 0 ? ` · ${blocked} blocked` : ""}`;
  }

  function draw() {
    const now = Date.now();
    drawFilter(shown);
    const bodies = groups
      .filter((status) => filter === "all" || filter === status)
      .flatMap((status) => {
        const inGroup = shown.filter((item) => item.status === status);
        if (inGroup.length === 0) return [];
        const body = node("tbody", "group");
        body.dataset["status"] = status;
        const head = node("tr", "group-head");
        const cell = node("th", "");
        cell.scope = "rowgroup";
        cell.colSpan = 5;
        cell.append(
          icon(mark[status], "mark"),
          node("span", "", label[status]),
          node("span", "count", String(inGroup.length)),
        );
        head.append(cell);
        body.append(head, ...inGroup.map((item) => row(item, now)));
        return [body];
      });
    // Every row is redrawn, so a control that had focus is found again by its item and role.
    const active = document.activeElement;
    const focused =
      active instanceof HTMLElement && ui.items.contains(active)
        ? active.dataset["focus"]
        : undefined;
    const headRow = ui.items.tHead;
    ui.items.replaceChildren(
      ...[ui.items.caption, headRow].filter((part) => part !== null),
      ...bodies,
    );
    if (focused !== undefined)
      for (const control of ui.items.querySelectorAll<HTMLElement>("[data-focus]"))
        if (control.dataset["focus"] === focused) control.focus({ preventScroll: true });
    ui.items.dataset["empty"] = String(bodies.length === 0);
    ui.empty.hidden = bodies.length > 0;
    if (bodies.length === 0)
      ui.empty.textContent =
        filter !== "all" && shown.length > 0
          ? `No item is ${label[filter].toLowerCase()} right now.`
          : mayAdd
            ? "Nothing on the board yet. Add the first item below, or ask your agent to fill it with upsert_items."
            : "Nothing on the board yet. Items appear here when someone with Contributor access adds them.";
    changed = new Set();
  }

  // Loads, moves, live notices and reconnects can each start a draw while another is in flight.
  // Each draw takes the next generation; only the newest one paints, so an older answer arriving
  // late never repaints over a newer one.
  let generation = 0;

  async function render() {
    const mine = ++generation;
    ui.items.setAttribute("aria-busy", "true");
    try {
      const all = await load();
      if (mine !== generation) return;
      shown = all;
      draw();
    } catch (error) {
      if (mine === generation) say(error instanceof Error ? error.message : String(error), "error");
    } finally {
      if (mine === generation) {
        ui.items.setAttribute("aria-busy", "false");
        ui.loading.hidden = true;
      }
    }
  }

  const refresh = () => {
    rendered = render();
    return rendered;
  };

  function show(to: Filter, mode: "push" | "replace" = "push") {
    filter = to;
    history[mode === "push" ? "pushState" : "replaceState"](
      null,
      "",
      to === "all" ? "./" : `?status=${to}`,
    );
    draw();
  }

  // Items whose move is still on its way. The select stays enabled, so it keeps keyboard focus
  // through the redraw; a second change meanwhile is put back instead of sent.
  const moving = new Set<string>();

  async function move(item: Item, select: HTMLSelectElement) {
    const to = select.value;
    if (!isStatus(to) || to === item.status) return;
    if (moving.has(item.key)) {
      select.value = item.status;
      return;
    }
    moving.add(item.key);
    select.setAttribute("aria-busy", "true");
    try {
      await api(`api/items/${encodeURIComponent(item.key)}/status`, {
        method: "POST",
        body: JSON.stringify({ status: to }),
      });
      say(`${item.title}: ${label[to].toLowerCase()}.`);
      changed.add(item.key);
      await refresh();
    } catch (error) {
      select.value = item.status;
      say(error instanceof Error ? error.message : String(error), "error");
    } finally {
      moving.delete(item.key);
      select.removeAttribute("aria-busy");
    }
  }

  addEventListener("popstate", () => {
    filter = filterFromLocation();
    draw();
  });

  ui.add.hidden = !mayAdd;
  ui.add.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(ui.add);
    const title = String(form.get("title") ?? "").trim();
    const owner = String(form.get("owner") ?? "");
    if (title === "") return;
    // The whole form waits for the answer, so nothing typed meanwhile is lost to the reset.
    const controls = [...ui.add.elements].filter(
      (control): control is HTMLInputElement | HTMLSelectElement | HTMLButtonElement =>
        control instanceof HTMLInputElement ||
        control instanceof HTMLSelectElement ||
        control instanceof HTMLButtonElement,
    );
    for (const control of controls) control.disabled = true;
    let added = false;
    try {
      const key = keyFor(title);
      await api("api/items", {
        method: "POST",
        body: JSON.stringify({ items: [{ key, title, owner: owner === "" ? null : owner }] }),
      });
      ui.add.reset();
      added = true;
      say(`Added: ${title}.`);
      changed.add(key);
      // A new item is todo: show it even when a filter would hide it.
      if (filter !== "all" && filter !== "todo") show("all");
      await refresh();
    } catch (error) {
      say(error instanceof Error ? error.message : String(error), "error");
    } finally {
      for (const control of controls) control.disabled = false;
      if (added) ui.add.querySelector("input")?.focus();
    }
  });

  // Live notices are wake-ups: refetch through the board's own route, never trust the event.
  live?.subscribe("items", (event) => {
    const keys =
      typeof event === "object" && event !== null && !Array.isArray(event)
        ? event["changed"]
        : null;
    if (Array.isArray(keys)) for (const key of keys) if (typeof key === "string") changed.add(key);
    void refresh();
  });
  live?.subscribe("bricole", (event) => {
    if (
      typeof event === "object" &&
      event !== null &&
      !Array.isArray(event) &&
      event["type"] === "published"
    )
      ui.published.hidden = false;
  });
  // After a dropped stream comes back, notices may have been missed: read the board again.
  live?.onReconnect(() => void refresh());
  ui.reload.addEventListener("click", () => location.reload());

  // A comment opens the view it was made on; if that view hides its item now, it shows them all,
  // so the shell finds the row.
  comments.onReveal(async (target) => {
    await rendered;
    if (target.path !== undefined) {
      const asked = filterOf(new URL(target.path, location.href).search);
      if (asked !== filter) show(asked);
    }
    const part = target.part;
    const key = part !== undefined && "entity" in part ? part.entity : undefined;
    const item = shown.find((candidate) => candidate.key === key);
    if (filter !== "all" && (item === undefined || item.status !== filter)) show("all");
  });
  comments.annotate();

  try {
    members = await people.list();
    fillOwners();
  } catch {
    say("Could not load who this board is shared with, so names may be missing.", "error");
  }
  await refresh();
}

connect().then(start, (error: unknown) => {
  ui.items.setAttribute("aria-busy", "false");
  ui.loading.hidden = true;
  say(
    error instanceof Error
      ? `This board could not reach its host: ${error.message}`
      : "This board could not reach its host.",
    "error",
  );
});
