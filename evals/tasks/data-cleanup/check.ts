import type { CheckFn } from "../../src/types";

type Person = { name: string; phone: string };

const check: CheckFn = async (ctx) => {
  const { unique, people } = ctx.expected as { unique: number; people: Record<string, Person> };
  const rows = await ctx.csv("contacts_clean.csv");
  if (!rows) return [{ name: "CSV parses", pass: false, detail: "missing or invalid" }];
  const cols = Object.keys(rows[0] ?? {});
  const emails = rows.map((r) => r.email ?? "");
  const wrongName = rows.filter((r) => people[r.email ?? ""] && people[r.email!]!.name !== r.name);
  const wrongPhone = rows.filter((r) => people[r.email ?? ""] && people[r.email!]!.phone !== r.phone);
  return [
    { name: "CSV parses", pass: true },
    { name: "columns are name, email, phone", pass: cols.join(",") === "name,email,phone", detail: cols.join(",") },
    { name: `one row per person (${unique})`, pass: rows.length === unique, detail: `${rows.length} rows` },
    { name: "emails lower case and unique", pass: emails.every((e) => e === e.toLowerCase().trim()) && new Set(emails).size === emails.length },
    { name: "every expected person present", pass: Object.keys(people).every((e) => emails.includes(e)) },
    { name: "names title-cased correctly", pass: wrongName.length === 0, detail: wrongName.slice(0, 3).map((r) => r.name).join(", ") || undefined },
    { name: "phones in E.164", pass: wrongPhone.length === 0, detail: wrongPhone.slice(0, 3).map((r) => r.phone).join(", ") || undefined },
  ];
};
export default check;
