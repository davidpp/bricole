// Marks and small product scenes play once, at the speed of a hand, when the reader reaches them.
// The settled frame is the default: CSS holds a pre-state only under html[data-motion], and
// only until the element is seen. An element with data-follows waits for the element it names, so
// a sequence keeps its order however the layout stacks, and still plays only once it is reached.
const root = document.documentElement;
const targets = [...document.querySelectorAll<HTMLElement>(".on-view")];
const reached = new WeakSet<Element>();

const play = (element: HTMLElement) => {
  element.setAttribute("data-seen", "");
  if (!element.id) return;
  for (const follower of document.querySelectorAll<HTMLElement>(`[data-follows="${element.id}"]`)) {
    if (reached.has(follower)) play(follower);
  }
};

if (root.hasAttribute("data-motion") && "IntersectionObserver" in window) {
  // Reached once it is clear of the bottom edge; anything already above the viewport counts too.
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting && entry.boundingClientRect.top >= 0) continue;
        const element = entry.target as HTMLElement;
        observer.unobserve(element);
        reached.add(element);
        const leader = element.dataset.follows;
        if (!leader || document.getElementById(leader)?.hasAttribute("data-seen")) play(element);
      }
    },
    { rootMargin: "0px 0px -16% 0px" },
  );
  for (const target of targets) observer.observe(target);
  // Tells the page's failsafe that the pre-states have someone to release them.
  root.setAttribute("data-marks", "");
} else {
  for (const target of targets) target.setAttribute("data-seen", "");
}
