import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

test("the pump panel uses the selected primary pump and prevents confirming an incompatible secondary", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "vertical-pump-panel-"));
  try {
    const bundle = await build({
      stdin: {
        contents: `import { renderToStaticMarkup } from "react-dom/server";
          import { AllowedPumpPanel } from "./app/allowed-pump-tools";
          export const render = props => renderToStaticMarkup(<AllowedPumpPanel {...props} />);`,
        loader: "tsx", resolveDir: fileURLToPath(new URL("../", import.meta.url)),
      },
      bundle: true, platform: "node", format: "cjs", write: false, jsx: "automatic", loader: { ".css": "empty" },
    });
    const output = join(temporary, "render.cjs");
    await writeFile(output, bundle.outputFiles[0].contents);
    const { render } = createRequire(import.meta.url)(output);
    const catalogue = ["horizontal_multistage","vertical_multistage"].map(type => ({
      id: type, type, model: type, manufacturer: "Test", series: "Series", medium: "water",
      curve: [[0,30],[10,20],[20,10]],
    }));
    const input = { calculated: true, flowRate: 10, head: 20, staticHead: 0, workingPumpCount: 1,
      reservePumpCount: 0, medium: "water", selectedPumpId: "horizontal_multistage" };
    const props = { input, catalogue, settings: { manufacturerDiscounts: {} }, onAddToSpec: () => {} };
    const secondary = (primaryId, selectedPumpId = input.selectedPumpId) => render({
      ...props, id: "input2", input: { ...input, selectedPumpId }, primaryInput: { ...input, selectedPumpId: primaryId },
    });
    const disabled = /class="button button--spec" disabled/;
    const restricted = secondary("vertical_multistage");
    assert.match(restricted, /Test vertical_multistage/);
    assert.doesNotMatch(restricted, /Test horizontal_multistage/);
    assert.match(restricted, disabled);
    assert.doesNotMatch(secondary("vertical_multistage", "vertical_multistage"), disabled);
    const pending = render({ ...props, id: "input2", primaryInput: { ...input, calculated: false, selectedPumpId: "vertical_multistage" } });
    for (const unrestricted of [secondary("horizontal_multistage"), secondary(undefined), pending, render({ ...props, id: "input" })]) {
      assert.match(unrestricted, /Test horizontal_multistage/);
      assert.match(unrestricted, /Test vertical_multistage/);
      assert.doesNotMatch(unrestricted, disabled);
    }
  } finally {
    assert.equal(dirname(resolve(temporary)), resolve(tmpdir()));
    await rm(temporary, { recursive: true, force: true });
  }
});
