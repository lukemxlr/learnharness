import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseHTML } from "linkedom";
import { prepareInk } from "../plugins/rich-code-blocks/src/appearance.ts";

test("only visible TikZ blue highlights follow the dark theme", () => {
	const { document } = parseHTML('<html><body><svg><path fill="#0000B3" stroke="#0000b3"/><mask><path fill="#0000b3"/></mask><pattern><path stroke="#0000b3"/></pattern><circle fill="#0000ff"/></svg></body></html>');
	Object.assign(globalThis, { document });
	const svg = document.querySelector("svg")!;
	const other = svg.cloneNode(true) as SVGSVGElement;
	const variable = "--rich-code-blocks-tikz-blue";
	prepareInk(svg, "tikz");
	for (const attr of ["fill", "stroke"]) assert.equal(svg.querySelector("path")!.getAttribute(attr), `var(${variable})`);
	for (const tag of ["mask", "pattern"]) {
		const protectedRoot = svg.querySelector<SVGElement>(tag)!;
		assert.equal(protectedRoot.style.getPropertyValue(variable), "#0000b3");
		assert.equal(protectedRoot.querySelector("path")!.getAttribute(tag === "mask" ? "fill" : "stroke"), "#0000b3");
	}
	assert.equal(svg.querySelector("circle")!.getAttribute("fill"), "#0000ff");
	prepareInk(other, "smiles");
	assert.equal(other.querySelector("path")!.getAttribute("stroke"), "#0000b3");
	const css = readFileSync("plugins/rich-code-blocks/src/styles.css", "utf8");
	assert.match(css, /^\.rich-code-blocks\[data-language="tikz"\]\s*\{\s*--rich-code-blocks-tikz-blue: #0000b3;/m);
	assert.match(css, /:root:not\(\.light\) \.rich-code-blocks\[data-language="tikz"\]\s*\{\s*--rich-code-blocks-tikz-blue: #82baff;/);
});
