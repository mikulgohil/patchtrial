import { parentPort, workerData } from "node:worker_threads";
import { parse } from "acorn";
import { getQuickJS } from "quickjs-emscripten";

const { code, inputs }: { code: string; inputs: number[][] } = workerData;

// Wrapping an arbitrary response in braces is insufficient. It could close
// the function early, run a statement at module scope and reopen a block.
function validateModule() {
  try {
    const { body } = parse(code, { ecmaVersion: 2023, sourceType: "module" });
    const first = body[0];
    if (
      body.length === 1 &&
      first.type === "ExportNamedDeclaration" &&
      first.declaration?.type === "FunctionDeclaration" &&
      first.declaration.id?.name === "solve" &&
      first.declaration.end === code.length - 1
    )
      return;
    return "Invalid function boundary";
  } catch {
    return "Invalid JavaScript";
  }
}
const wasm = await getQuickJS();

function execute(args: number[]): number | string {
  const vm = wasm.newContext();
  let interrupted = false;
  try {
    vm.runtime.setMemoryLimit(4 * 1024 * 1024);
    vm.runtime.setMaxStackSize(128 * 1024);
    // A host scheduling pause must not turn an integer result into a timeout.
    // The parent retains a separate three-second wall clock watchdog.
    const start = process.threadCpuUsage();
    const expired = () => {
      const used = process.threadCpuUsage(start);
      return used.user + used.system >= 50_000;
    };
    vm.runtime.setInterruptHandler(() => (interrupted ||= expired()));
    // Avoid time/randomness in replay. Capture the error classifier before
    // running user code. Never dump arbitrary thrown objects into Node.
    const setup = vm.evalCode(
      "delete globalThis.Date; delete Math.random; " +
        '((get)=>e=>{const msg=get(e??{}, "message")?.value;' +
        'return msg==="out of memory" || msg==="stack overflow";})(Object.getOwnPropertyDescriptor)',
    );
    if (setup.error) {
      setup.error.dispose();
      return "Guest initialization failed";
    }
    using classify = setup.value;
    const result = vm.evalCode(code, "solve.js", { type: "module" });
    if (result.error) {
      result.error.dispose();
      return "Module load failed";
    }
    using module = result.value;
    using solve = vm.getProp(module, "solve");
    const params = args.map((n) => vm.newNumber(n));
    try {
      const call = vm.callFunction(solve, vm.undefined, params);
      if (call.error) {
        using error = call.error;
        if (interrupted) return "Guest timeout";
        const classification = vm.callFunction(classify, vm.undefined, error);
        if (classification.error) {
          classification.error.dispose();
          return "Exception";
        }
        using resource = classification.value;
        return vm.eq(resource, vm.true) ? "Guest resource limit" : "Exception";
      }
      using value = call.value;
      if (interrupted || expired()) return "Guest timeout";
      if (vm.typeof(value) !== "number") return "Expected a number";
      const n = vm.getNumber(value);
      return Number.isSafeInteger(n) ? n : "Expected a safe integer";
    } finally {
      for (const arg of params) arg.dispose();
    }
  } finally {
    vm.dispose();
  }
}
const invalid = validateModule();
parentPort!.postMessage(inputs.map((args) => invalid ?? execute(args)));
