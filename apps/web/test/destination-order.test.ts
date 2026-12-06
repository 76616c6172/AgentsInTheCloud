import { expect, test } from "bun:test";
import { adjacentDestination, orderedDestinations } from "../src/client/destination-order.ts";

test("available destinations retain source order without duplicate stops", () => {
  const items = orderedDestinations(["hub", "filtered", "child", "hub", "parked", "other", "other"], id => id !== "filtered" && id !== "parked");
  expect(items).toEqual(["hub", "child", "other"]);
  expect(adjacentDestination(items, "hub", -1)).toBe("other");
  expect(adjacentDestination(items, "other", 1)).toBe("hub");
  expect(adjacentDestination(items, "filtered", -1)).toBe("other");
  expect(adjacentDestination(items, undefined, 1)).toBe("hub");
  expect(adjacentDestination([], undefined, 1)).toBeUndefined();
});
