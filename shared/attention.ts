import { pressureOf, type Pressure, type PressureInput } from "./pressure.ts";

/**
 * Vitals' items for Follow-up's Needs you: RAM (swap counts as RAM) or disk at the critical line, 95%. Running low (90%)
 * stays on Vitals' own surfaces only. Keys are the resource and the words carry no live number, so a reading that wobbles
 * between 95% and 97% sends nothing new (each send opens a connection); the live figure stays on Vitals' own screen.
 */
export function vitalsAttentionItems(input: PressureInput) {
  const pressure = pressureOf(input);
  const critical = pressure.items.filter((item) => item.level === "critical");
  const items: Array<{ key: "ram" | "disk"; title: string; detail: string; severity: "critical" }> = [];
  const ram = critical.find((item) => item.resource === "ram") ?? critical.find((item) => item.resource === "swap");
  if (ram) items.push({ key: "ram", title: "RAM is almost out", detail: "Over 95% used. Agents can be killed when it runs out; archiving idle ones frees theirs.", severity: "critical" });
  const disk = critical.find((item) => item.resource === "disk");
  if (disk) items.push({ key: "disk", title: "Disk is almost full", detail: "Over 95% used. Builds and agents fail once it's full.", severity: "critical" });
  return items;
}

/**
 * What the composer pill and the sidebar row's badge still show (the footer meters are information and show it all): the pressure minus what Follow-up shows in Needs you (`inbox`, item keys). Swap goes
 * with RAM. Without Follow-up `inbox` is empty and this is the pressure unchanged.
 */
export function pillPressure(pressure: Pressure, inbox: ReadonlySet<string>): Pressure {
  if (inbox.size === 0) return pressure;
  const items = pressure.items.filter((item) => !inbox.has(item.resource === "disk" ? "disk" : "ram"));
  return { level: items[0]?.level ?? "ok", items };
}
