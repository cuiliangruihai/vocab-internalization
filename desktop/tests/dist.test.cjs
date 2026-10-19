const test = require("node:test");
const assert = require("node:assert/strict");
const { distributionPlan, executePlan } = require("../dist.cjs");

test("distribution checks the unpacked app before creating installers", () => {
  const plan = distributionPlan([], { root: "/tmp/desktop-build", env: {} });
  assert.deepEqual(plan.map(stage => stage.name), ["build app", "check app", "create installers"]);
  assert.deepEqual(plan[0].args, ["run", "desktop:pack"]);
  assert.deepEqual(plan[1].args, ["run", "desktop:test:packaged"]);
  assert.ok(plan[2].args.includes("--prepackaged"));
  assert.equal(plan[2].args.at(plan[2].args.indexOf("--publish") + 1), "never");
  assert.ok(plan.every(stage => stage.options.shell === false));
});

test("unsigned mode and legacy identity option affect the initial app build", () => {
  for (const option of ["--unsigned", "--config.mac.identity=null"]) {
    const plan = distributionPlan([option], { env: {} });
    assert.deepEqual(plan[0].args.slice(-2), ["--", "--config.mac.identity=null"]);
    assert.ok(plan[2].args.includes("--config.mac.identity=null"));
    assert.ok(plan.every(stage => stage.options.env.CSC_IDENTITY_AUTO_DISCOVERY === "false"));
  }
  assert.throws(() => distributionPlan(["--prepackaged", "/unverified.app"]));
  assert.throws(() => distributionPlan(["--publish=always"]));
});

test("a failed build or app check prevents installer creation", () => {
  const plan = distributionPlan([]);
  for (const failingIndex of [0, 1]) {
    let calls = 0;
    assert.equal(executePlan(plan, () => ({ status: calls++ === failingIndex ? 7 : 0 })), 7);
    assert.equal(calls, failingIndex + 1);
  }
  let calls = 0;
  assert.equal(executePlan(plan, () => { calls++; return { error: new Error("not installed") }; }), 1);
  assert.equal(calls, 1);
});
