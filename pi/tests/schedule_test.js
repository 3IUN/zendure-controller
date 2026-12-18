// Smoke-Test fuer die Schedule-Emulation in shelly_shim.js (Astro-Digests).
//   ZDMC_LAT=52.52 ZDMC_LON=13.405 node tests/schedule_test.js
const assert = require("assert");
const shim = require("../shelly_shim.js");

let hit = [];
globalThis.__scriptEval = (c) => hit.push(c);

const now = new Date();
const sun = shim._sun(now);
const mins = now.getHours() * 60 + now.getMinutes();
let off = Math.round(mins - 1 - sun.rise);       // Ziel = jetzt-1 min
const sign = off < 0 ? "-" : "+";
const a = Math.abs(off);
const spec = "@sunrise" + sign + Math.floor(a / 60) + "h" + String(a % 60).padStart(2, "0")
           + "m * * SUN,MON,TUE,WED,THU,FRI,SAT";

shim.Shelly.call("Schedule.Create", { enable: true, timespec: spec,
  calls: [{ method: "Script.Eval", params: { id: 0, code: "sendAstroStatus('sunrise')" } }] }, function (r, err) {
  assert.strictEqual(err, 0);
  assert.strictEqual(shim._sched.list.length, 1);
  shim._sched.list[0].lastDay = -1;              // Ziel liegt in der Vergangenheit -> muss feuern
  shim._sched.tick();
  assert.deepStrictEqual(hit, ["sendAstroStatus('sunrise')"]);
  shim._sched.tick();
  assert.strictEqual(hit.length, 1);             // nicht doppelt am selben Tag
  shim.Shelly.call("Schedule.List", null, function (res) {
    assert.strictEqual(res.jobs.length, 1);
    shim.Shelly.call("Schedule.Delete", { id: 1 }, function () {
      assert.strictEqual(shim._sched.list.length, 0);
      console.log("OK schedule_test");
      process.exit(0);
    });
  });
});
