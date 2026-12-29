import { expect, it } from "vitest";
import { browserSteps } from "./task-preview.js";

it("accepts a single CSS selector or bounded steps ending in an assertion", () => {
  expect(browserSteps("#ready")[0].action).toBe("visible");
  expect(browserSteps("click: .open\ntext: Done").map(item => item.action)).toEqual(["click", "text"]);
  for (const invalid of ["click: button", "visible:", "#row\n".repeat(13)]) {
    expect(() => browserSteps(invalid)).toThrow();
  }
});
