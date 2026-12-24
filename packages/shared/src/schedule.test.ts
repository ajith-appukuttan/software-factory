import { describe, expect, it } from "vitest";
import { clockTime, describeCron, describeWhen, zoneLabel } from "./schedule";

describe("describing schedules", () => {
  it("names the shapes the form makes", () => {
    expect(describeCron("40 8 * * 1-5")).toBe("Weekdays at 8:40 AM");
    expect(describeCron("0 17 * * *")).toBe("Every day at 5:00 PM");
    expect(describeCron("30 9 * * 1")).toBe("Every Monday at 9:30 AM");
    expect(describeCron("0 9 * * 1,3,5")).toBe("Every Monday, Wednesday and Friday at 9:00 AM");
    expect(describeCron("0 0 * * 0")).toBe("Every Sunday at 12:00 AM");
    expect(describeCron("15 12 1 * *")).toBe("Monthly on the 1st at 12:15 PM");
    expect(describeCron("0 8 22 * *")).toBe("Monthly on the 22nd at 8:00 AM");
    expect(describeCron("5 * * * *")).toBe("Every hour at :05");
    expect(describeCron("0 */6 * * *")).toBe("Every 6 hours at :00");
    expect(describeCron("0 9 * 1 *")).toBeNull();
    expect(describeCron("nonsense")).toBeNull();
  });

  it("adds the zone, and shows one-offs in that zone", () => {
    expect(describeWhen({ cron: "40 8 * * 1-5" }, "America/New_York")).toBe("Weekdays at 8:40 AM (New York)");
    expect(describeWhen({ cron: "0 9 * 1 *" }, "UTC")).toBe('On the schedule "0 9 * 1 *" (UTC)');
    expect(describeWhen({ runAt: "2026-12-18T14:00:00Z" }, "America/New_York")).toBe("Once on Dec 18, 2026, 9:00 AM (New York)");
    expect(zoneLabel("America/Los_Angeles")).toBe("Los Angeles");
    expect(clockTime(12, 0)).toBe("12:00 PM");
  });
});
