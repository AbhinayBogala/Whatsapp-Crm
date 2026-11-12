import { describe, expect, it } from "vitest";
import { containsKeyword, typoBudget, withinEdits } from "./keyword-match";

describe("containsKeyword", () => {
  it("matches the keyword as a whole word", () => {
    expect(containsKeyword("i need support please", "support")).toBe(true);
    expect(containsKeyword("support!", "support")).toBe(true);
    expect(containsKeyword("nothing here", "support")).toBe(false);
  });

  it("does not fire a short keyword inside another word", () => {
    for (const text of ["this", "shipping", "which one", "something", "his"]) {
      expect(containsKeyword(text, "hi")).toBe(false);
    }
    expect(containsKeyword("hi there", "hi")).toBe(true);
    expect(containsKeyword("oh hi!", "hi")).toBe(true);
  });

  it("ignores spacing differences in either direction", () => {
    expect(containsKeyword("tell me about the boot camp", "bootcamp")).toBe(true);
    expect(containsKeyword("is the bootcamp open", "boot camp")).toBe(true);
    expect(containsKeyword("boot-camp details", "bootcamp")).toBe(true);
  });

  it("forgives small typos in longer keywords", () => {
    expect(containsKeyword("bootcmap price", "bootcamp")).toBe(true);
    expect(containsKeyword("botcamp", "bootcamp")).toBe(true);
    expect(containsKeyword("bootcampp", "bootcamp")).toBe(true);
    expect(containsKeyword("i want a refnd", "refund")).toBe(true);
  });

  it("does not forgive typos in short keywords", () => {
    expect(containsKeyword("bye", "buy")).toBe(false);
    expect(containsKeyword("held", "help")).toBe(false);
  });

  it("requires the first letter to match before forgiving a typo", () => {
    expect(containsKeyword("show much", "how much")).toBe(false);
    expect(containsKeyword("how muhc is it", "how much")).toBe(true);
  });

  it("rejects words that are merely similar in length", () => {
    expect(containsKeyword("bookshop", "bootcamp")).toBe(false);
    expect(containsKeyword("boat ramp", "bootcamp")).toBe(false);
  });

  it("matches a keyword that starts a longer word", () => {
    expect(containsKeyword("any bootcamps soon", "bootcamp")).toBe(true);
    expect(containsKeyword("that was helpful", "help")).toBe(true);
    // Too short to be a safe prefix.
    expect(containsKeyword("buyer", "buy")).toBe(false);
  });

  it("matches stretched greetings", () => {
    expect(containsKeyword("hii", "hi")).toBe(true);
    expect(containsKeyword("hiiii", "hi")).toBe(true);
    expect(containsKeyword("heyyy", "hey")).toBe(true);
    expect(containsKeyword("hit", "hi")).toBe(false);
  });

  it("works for non-Latin scripts", () => {
    expect(containsKeyword("मुझे मदद चाहिए", "मदद")).toBe(true);
    expect(containsKeyword("привет всем", "привет")).toBe(true);
  });

  it("falls back to a literal match for keywords with no letters or digits", () => {
    expect(containsKeyword("hello 👋", "👋")).toBe(true);
    expect(containsKeyword("hello", "👋")).toBe(false);
  });

  it("returns false for empty text", () => {
    expect(containsKeyword("", "help")).toBe(false);
    expect(containsKeyword("   ", "help")).toBe(false);
  });
});

describe("typoBudget", () => {
  it("scales with keyword length", () => {
    expect(typoBudget(4)).toBe(0);
    expect(typoBudget(5)).toBe(1);
    expect(typoBudget(8)).toBe(1);
    expect(typoBudget(9)).toBe(2);
  });
});

describe("withinEdits", () => {
  it("counts a swap of neighbouring letters as one edit", () => {
    expect(withinEdits("bootcmap", "bootcamp", 1)).toBe(true);
  });

  it("counts inserts, deletes and replacements", () => {
    expect(withinEdits("botcamp", "bootcamp", 1)).toBe(true);
    expect(withinEdits("bootcampp", "bootcamp", 1)).toBe(true);
    expect(withinEdits("bootcemp", "bootcamp", 1)).toBe(true);
    expect(withinEdits("bxxtcamp", "bootcamp", 1)).toBe(false);
    expect(withinEdits("bxxtcamp", "bootcamp", 2)).toBe(true);
  });
});

describe("containsKeyword with combining marks", () => {
  it("keeps words with vowel signs whole", () => {
    expect(containsKeyword("इसकी कीमत क्या है", "कीमत")).toBe(true);
    expect(containsKeyword("इसकी कीमत क्या है", "की")).toBe(false);
  });
});
