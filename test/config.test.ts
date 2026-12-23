import { test } from "node:test";
import assert from "node:assert/strict";
import { config, effortFor, resolveConfig } from "../src/config.js";

test("effort follows schema size in auto mode, and a fixed setting overrides it", () => {
  assert.equal(effortFor(1_000, config), "low");
  assert.equal(effortFor(config.effortBands.low, config), "low", "the boundary belongs to the smaller band");
  assert.equal(effortFor(config.effortBands.low + 1, config), "medium");
  assert.equal(effortFor(config.effortBands.medium + 1, config), "high", "above every band");
  assert.equal(effortFor(1_000, { ...config, modelEffort: "xhigh" }), "xhigh");
});

test("effort comes from the flag, then the environment, and rejects anything unknown", () => {
  assert.equal(resolveConfig({ DBTRUTH_MODEL_EFFORT: "low" }).modelEffort, "low");
  assert.equal(resolveConfig({ DBTRUTH_MODEL_EFFORT: "low" }, { modelEffort: "max" }).modelEffort, "max", "the flag wins");
  assert.equal(resolveConfig({ DBTRUTH_MODEL_EFFORT: "auto" }).modelEffort, "auto");
  assert.equal(resolveConfig({}).modelEffort, config.modelEffort);
  assert.throws(() => resolveConfig({ DBTRUTH_MODEL_EFFORT: "turbo" }), /DBTRUTH_MODEL_EFFORT/);
});

test("numbers come from the environment and flags, flags win, non-numbers are refused", () => {
  const c = resolveConfig({ DBTRUTH_SAMPLE_ROWS: "100", DBTRUTH_JOIN_BROKEN: "0.6" }, { sampleRows: "200" });
  assert.equal(c.sampleRows, 200);
  assert.equal(c.join.broken, 0.6);
  assert.equal(c.join.confirmed, config.join.confirmed, "untouched values keep their defaults");
  assert.throws(() => resolveConfig({ DBTRUTH_BUDGET_SECONDS: "soon" }), /not a number/);
  assert.deepEqual(config.join, { confirmed: 0.95, broken: 0.5 }, "resolveConfig never mutates the defaults");
  assert.deepEqual(config.effortBands, { low: 4_000, medium: 12_000 });
});

test("every override is checked against its range, and the invariants between tunables hold", () => {
  assert.throws(() => resolveConfig({ DBTRUTH_STATEMENT_TIMEOUT_SECONDS: "0" }), /below the minimum/, "zero would disable the timeout in Postgres");
  assert.throws(() => resolveConfig({ DBTRUTH_SAMPLE_ROWS: "2.5" }), /whole number/);
  assert.throws(() => resolveConfig({ DBTRUTH_JOIN_CONFIRMED: "1.5" }), /above the maximum/);
  assert.throws(() => resolveConfig({ DBTRUTH_JOIN_BROKEN: "0.99" }), /must not exceed join\.confirmed/, "the broken band cannot sit above the confirmed one");
  assert.throws(() => resolveConfig({ DBTRUTH_SAMPLE_ROWS: "10" }), /sampleRowsShown/, "cannot show more rows than are sampled");
  assert.throws(() => resolveConfig({ DBTRUTH_EFFORT_LOW_UP_TO_TOKENS: "20000" }), /effortBands\.low/);
  assert.equal(resolveConfig({ DBTRUTH_EFFORT_LOW_UP_TO_TOKENS: "100" }).effortBands.low, 100);
  assert.equal(resolveConfig({ DBTRUTH_EXTRACT_BUDGET_SHARE: "0.9" }).extractBudgetShare, 0.9);
  assert.throws(() => resolveConfig({ DBTRUTH_EXTRACT_BUDGET_SHARE: "2" }), /above the maximum/);
});

test("pilotPages is a whole number of at least 1, from DBTRUTH_PILOT_PAGES or --pilot-pages, and 100 by default", () => {
  assert.equal(config.pilotPages, 100);
  assert.equal(resolveConfig({ DBTRUTH_PILOT_PAGES: "20" }).pilotPages, 20);
  assert.equal(resolveConfig({ DBTRUTH_PILOT_PAGES: "20" }, { pilotPages: "300" }).pilotPages, 300, "the flag wins");
  assert.throws(() => resolveConfig({ DBTRUTH_PILOT_PAGES: "0" }), /^Error: DBTRUTH_PILOT_PAGES \/ --pilot-pages: 0 is below the minimum 1$/, "a pilot that reads no page measures nothing");
  assert.throws(() => resolveConfig({}, { pilotPages: "2.5" }), /--pilot-pages: 2\.5 must be a whole number/);
});

test("denseKeyShare is 0.9 by default, from 0 to 1, from DBTRUTH_DENSE_KEY_SHARE or --dense-key-share", () => {
  assert.equal(config.denseKeyShare, 0.9);
  assert.equal(resolveConfig({ DBTRUTH_DENSE_KEY_SHARE: "0.5" }).denseKeyShare, 0.5);
  assert.equal(resolveConfig({ DBTRUTH_DENSE_KEY_SHARE: "0.5" }, { denseKeyShare: "0" }).denseKeyShare, 0, "the flag wins, and 0 is allowed");
  assert.throws(() => resolveConfig({}, { denseKeyShare: "1.5" }), /^Error: DBTRUTH_DENSE_KEY_SHARE \/ --dense-key-share: 1\.5 is above the maximum 1$/);
  assert.throws(() => resolveConfig({ DBTRUTH_DENSE_KEY_SHARE: "-0.1" }), /is below the minimum 0/);
});

test("weakEvidenceMaxCandidates is 50 by default, a whole number of at least 0, from DBTRUTH_WEAK_EVIDENCE_MAX_CANDIDATES or --weak-evidence-max-candidates", () => {
  assert.equal(config.weakEvidenceMaxCandidates, 50);
  assert.equal(resolveConfig({ DBTRUTH_WEAK_EVIDENCE_MAX_CANDIDATES: "10" }).weakEvidenceMaxCandidates, 10);
  assert.equal(resolveConfig({ DBTRUTH_WEAK_EVIDENCE_MAX_CANDIDATES: "10" }, { weakEvidenceMaxCandidates: "0" }).weakEvidenceMaxCandidates, 0, "the flag wins, and 0 turns the check off");
  assert.throws(() => resolveConfig({}, { weakEvidenceMaxCandidates: "2.5" }), /^Error: DBTRUTH_WEAK_EVIDENCE_MAX_CANDIDATES \/ --weak-evidence-max-candidates: 2\.5 must be a whole number$/);
  assert.throws(() => resolveConfig({ DBTRUTH_WEAK_EVIDENCE_MAX_CANDIDATES: "-1" }), /is below the minimum 0/);
});

test("categoricalMinRowsPerValue is 2 by default, at least 1, from DBTRUTH_CATEGORICAL_MIN_ROWS_PER_VALUE or --categorical-min-rows-per-value", () => {
  assert.equal(config.categoricalMinRowsPerValue, 2);
  assert.equal(resolveConfig({ DBTRUTH_CATEGORICAL_MIN_ROWS_PER_VALUE: "3" }).categoricalMinRowsPerValue, 3);
  assert.equal(resolveConfig({ DBTRUTH_CATEGORICAL_MIN_ROWS_PER_VALUE: "3" }, { categoricalMinRowsPerValue: "1.5" }).categoricalMinRowsPerValue, 1.5, "the flag wins, and a fraction is allowed");
  assert.equal(resolveConfig({}, { categoricalMinRowsPerValue: "1" }).categoricalMinRowsPerValue, 1, "1 is the old rule: one repeated value is enough");
  assert.throws(() => resolveConfig({}, { categoricalMinRowsPerValue: "0.5" }), /^Error: DBTRUTH_CATEGORICAL_MIN_ROWS_PER_VALUE \/ --categorical-min-rows-per-value: 0\.5 is below the minimum 1$/, "below 1 a value that never repeats would count as a category");
});

test("checkHitRateTolerance is 0.01 by default, from 0 to 1, from DBTRUTH_CHECK_HIT_RATE_TOLERANCE or --check-hit-rate-tolerance", () => {
  assert.equal(config.checkHitRateTolerance, 0.01);
  assert.equal(resolveConfig({ DBTRUTH_CHECK_HIT_RATE_TOLERANCE: "0.05" }).checkHitRateTolerance, 0.05);
  assert.equal(resolveConfig({ DBTRUTH_CHECK_HIT_RATE_TOLERANCE: "0.05" }, { checkHitRateTolerance: "0" }).checkHitRateTolerance, 0, "the flag wins, and 0 is allowed");
  assert.throws(() => resolveConfig({}, { checkHitRateTolerance: "1.5" }), /^Error: DBTRUTH_CHECK_HIT_RATE_TOLERANCE \/ --check-hit-rate-tolerance: 1\.5 is above the maximum 1$/);
  assert.throws(() => resolveConfig({ DBTRUTH_CHECK_HIT_RATE_TOLERANCE: "-0.1" }), /is below the minimum 0/);
});

test("mcpCallBudgetSeconds is 20 by default, above 0, from DBTRUTH_MCP_CALL_BUDGET_SECONDS or --mcp-call-budget-seconds", () => {
  assert.equal(config.mcpCallBudgetSeconds, 20);
  assert.equal(resolveConfig({ DBTRUTH_MCP_CALL_BUDGET_SECONDS: "5" }).mcpCallBudgetSeconds, 5);
  assert.equal(resolveConfig({ DBTRUTH_MCP_CALL_BUDGET_SECONDS: "5" }, { mcpCallBudgetSeconds: "0.001" }).mcpCallBudgetSeconds, 0.001, "the flag wins, and a millisecond is allowed");
  assert.throws(() => resolveConfig({}, { mcpCallBudgetSeconds: "0" }), /^Error: DBTRUTH_MCP_CALL_BUDGET_SECONDS \/ --mcp-call-budget-seconds: 0 is below the minimum 0\.001$/, "a call with no time measures nothing");
});

test("readmeMaxTokens is 7,500 by default, a whole number of at least 1,000, from DBTRUTH_README_MAX_TOKENS or --readme-max-tokens", () => {
  assert.equal(config.readmeMaxTokens, 7_500);
  assert.equal(resolveConfig({ DBTRUTH_README_MAX_TOKENS: "3000" }).readmeMaxTokens, 3_000);
  assert.equal(resolveConfig({ DBTRUTH_README_MAX_TOKENS: "3000" }, { readmeMaxTokens: "20000" }).readmeMaxTokens, 20_000, "the flag wins");
  assert.throws(() => resolveConfig({}, { readmeMaxTokens: "999" }), /^Error: DBTRUTH_README_MAX_TOKENS \/ --readme-max-tokens: 999 is below the minimum 1000$/, "under that its headings alone would not fit");
  assert.throws(() => resolveConfig({ DBTRUTH_README_MAX_TOKENS: "2500.5" }), /must be a whole number/);
});
