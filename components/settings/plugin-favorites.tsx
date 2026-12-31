"use client";

import { useEffect, useState } from "react";
import { Star } from "lucide-react";

const key = "lh.plugin-favorites.v1";

export function usePluginFavorites() {
	const [items, setItems] = useState<string[]>([]);
	const [temporary, setTemporary] = useState(false);
	useEffect(() => {
		try {
			const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
			if (Array.isArray(stored)) setItems(stored.filter(id => typeof id === "string"));
		} catch { setTemporary(true); }
	}, []);
	function toggle(id: string) {
		const next = items.includes(id) ? items.filter(item => item !== id) : [...items, id];
		setItems(next);
		try {
			localStorage.setItem(key, JSON.stringify(next));
			setTemporary(false);
		} catch { setTemporary(true); }
	}
	return { items, toggle, temporary };
}

export type Favorites = ReturnType<typeof usePluginFavorites>;

export function FavoriteButton({ favorites, id, name }: { favorites: Favorites; id: string; name: string }) {
	const active = favorites.items.includes(id);
	return <button type="button" className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-accent"
		aria-pressed={active} aria-label={`Favorite ${name}`} title={active ? "Remove from favorites" : "Add to favorites"}
		onClick={() => favorites.toggle(id)}>
		<Star aria-hidden="true" className={active ? "size-4 fill-current text-primary" : "size-4 text-muted-foreground"} />
	</button>;
}
