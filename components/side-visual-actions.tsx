"use client";

import { useEffect, useRef, useState } from "react";
import type { SideThreadOpenArgs } from "./use-side-thread";

type Visual = HTMLImageElement | SVGSVGElement;

async function snapshot(visual: Visual): Promise<string> {
	const img = visual instanceof HTMLImageElement ? visual : new Image();
	if (visual instanceof SVGSVGElement) {
		const svg = visual.cloneNode(true) as SVGSVGElement;
		const { width, height } = visual.getBoundingClientRect();
		svg.setAttribute("width", String(Math.ceil(width)));
		svg.setAttribute("height", String(Math.ceil(height)));
		img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
	}
	await img.decode();
	const canvas = document.createElement("canvas");
	const ctx = canvas.getContext("2d");
	if (!ctx || !img.naturalWidth || !img.naturalHeight) throw new Error();
	for (const limit of [1280, 900, 600, 400]) {
		const scale = Math.min(1, limit / Math.max(img.naturalWidth, img.naturalHeight));
		canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
		canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
		ctx.fillStyle = "#fff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
		const data = canvas.toDataURL("image/png").split(",")[1];
		if (data && data.length <= 700_000) return data;
	}
	throw new Error();
}

/** Observe only this message part. Diagram and image cards can load asynchronously. */
export function SideVisualActions({ chatId, source, open }: {
	chatId: string; source: string; open: (args: SideThreadOpenArgs) => void;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const [items, setItems] = useState<Visual[]>([]);
	const [error, setError] = useState(false);
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		const part = ref.current?.previousElementSibling;
		if (!part) return;
		const scan = () => setItems(Array.from(part.querySelectorAll<Visual>(
			':is([data-testid="visual-svg"], [data-testid="image-card"], [data-testid="submitted-images"]) img, [data-streamdown="mermaid"] > div > svg'
		)));
		scan();
		const observer = new MutationObserver(scan);
		observer.observe(part, { childList: true, subtree: true });
		return () => observer.disconnect();
	}, [source]);
	return <div ref={ref} hidden={!items.length} className="font-ui text-xs text-muted-foreground">
		{items.map((item, index) => {
			const label = (item instanceof HTMLImageElement ? item.alt || "Image" : "Diagram").slice(0, 120);
			const text = items.length > 1 ? label + " " + (index + 1) : label;
			return <button key={index} type="button" className="p-2 hover:underline" disabled={busy} onClick={async event => {
				const element = event.currentTarget;
				setBusy(true); setError(false);
				try {
					const image = await snapshot(item);
					const imageSupported = await fetch("/api/chats/" + chatId + "/side-chats?imageSupport")
						.then(res => res.json()).then(data => data.supported).catch(() => null);
					if (element.isConnected && item.isConnected) open({ anchor: { kind: "element", element },
						passage: { sourceMessageId: source, text, image, imageSupported } });
				} catch { setError(true); }
				finally { setBusy(false); }
			}}>Ask about {text}</button>;
		})}
		{error && <span role="alert">Could not capture this image. Nothing was sent.</span>}
	</div>;
}
