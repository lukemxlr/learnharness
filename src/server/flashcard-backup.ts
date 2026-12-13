export function countFlashcardsJson(bytes: Buffer | undefined): number {
	if (!bytes) return 0;
	try {
		const parsed = JSON.parse(bytes.toString("utf8")) as unknown;
		if (Array.isArray(parsed)) return parsed.length;
		if (parsed && typeof parsed === "object") {
			const rec = parsed as Record<string, unknown>;
			// Official Flashcards core-plugin v1 store: { version: 1, decks: [...], propositions: { [id]: { cues: [...] } } }
			if (rec.propositions && typeof rec.propositions === "object" && !Array.isArray(rec.propositions)) {
				let totalCues = 0;
				const props = Object.values(rec.propositions as Record<string, unknown>);
				for (const p of props) {
					if (p && typeof p === "object" && Array.isArray((p as Record<string, unknown>).cues)) {
						const cues = (p as { cues: Array<{ deleted?: boolean }> }).cues;
						totalCues += cues.filter((c) => c && !c.deleted).length;
					}
				}
				return totalCues > 0 ? totalCues : props.length;
			}
			if (Array.isArray(rec.cards)) return rec.cards.length;
			if (rec.cards && typeof rec.cards === "object") return Object.keys(rec.cards).length;
		}
	} catch {
		/* ignore malformed flashcards file */
	}
	return 0;
}

export function mergeFlashcardsJson(existingBytes: Buffer | null, incomingBytes: Buffer): { mergedText: string; addedOrUpdated: number } {
	if (!existingBytes) {
		return {
			mergedText: incomingBytes.toString("utf8"),
			addedOrUpdated: countFlashcardsJson(incomingBytes),
		};
	}
	try {
		const existing = JSON.parse(existingBytes.toString("utf8")) as Record<string, unknown>;
		const incoming = JSON.parse(incomingBytes.toString("utf8")) as Record<string, unknown>;

		// Official Flashcards core-plugin v1 store: { version: 1, revision, settings, decks, propositions, reviews, batches, fileSources, creationReceipts }
		if (
			existing.version === 1 &&
			incoming.version === 1 &&
			existing.propositions &&
			typeof existing.propositions === "object" &&
			incoming.propositions &&
			typeof incoming.propositions === "object" &&
			Array.isArray(existing.decks) &&
			Array.isArray(incoming.decks)
		) {
			const mergedProps: Record<string, Record<string, unknown>> = {
				...(existing.propositions as Record<string, Record<string, unknown>>),
			};
			let addedOrUpdated = 0;
			const activeCueCount = (p: Record<string, unknown>): number =>
				Array.isArray(p.cues)
					? Math.max(1, (p.cues as Array<{ deleted?: boolean }>).filter((c) => c && !c.deleted).length)
					: 1;

			for (const [id, rawInc] of Object.entries(incoming.propositions as Record<string, Record<string, unknown>>)) {
				if (!rawInc || typeof rawInc !== "object") continue;
				const prev = mergedProps[id];
				if (!prev) {
					mergedProps[id] = rawInc;
					addedOrUpdated += activeCueCount(rawInc);
				} else {
					const prevVer = typeof prev.version === "number" ? prev.version : 0;
					const incVer = typeof rawInc.version === "number" ? rawInc.version : 0;
					const prevCues = Array.isArray(prev.cues) ? (prev.cues as Array<Record<string, unknown>>) : [];
					const incCues = Array.isArray(rawInc.cues) ? (rawInc.cues as Array<Record<string, unknown>>) : [];
					if (incVer > prevVer) {
						mergedProps[id] = rawInc;
						addedOrUpdated += activeCueCount(rawInc);
					} else {
						const prevCueIds = new Set(prevCues.map((c) => String(c.id ?? "")));
						const extraCues = incCues.filter((c) => !c.deleted && typeof c.id === "string" && !prevCueIds.has(c.id));
						if (extraCues.length > 0) {
							mergedProps[id] = {
								...prev,
								version: Math.max(prevVer, incVer) + 1,
								cues: [...prevCues, ...extraCues],
							};
							addedOrUpdated += extraCues.length;
						}
					}
					if (prev.archived === true || rawInc.archived === true) mergedProps[id] = { ...mergedProps[id], archived: true };
				}
			}

			// Merge decks by id, unioning propositionIds
			const mergedDecks: Array<Record<string, unknown> & { propositionIds: string[] }> = (
				existing.decks as Array<Record<string, unknown>>
			).map((d) => ({
				...d,
				propositionIds: Array.isArray(d.propositionIds) ? [...(d.propositionIds as string[])] : [],
			}));
			const deckById = new Map<string, Record<string, unknown> & { propositionIds: string[] }>(
				mergedDecks.map((d) => [String(d.id ?? ""), d]),
			);
			for (const rawDeck of incoming.decks as Array<Record<string, unknown>>) {
				if (!rawDeck || typeof rawDeck !== "object" || typeof rawDeck.id !== "string") continue;
				const existingDeck = deckById.get(rawDeck.id);
				const incPropIds = Array.isArray(rawDeck.propositionIds) ? (rawDeck.propositionIds as string[]) : [];
				if (!existingDeck) {
					const copy = { ...rawDeck, propositionIds: [...incPropIds] };
					mergedDecks.push(copy);
					deckById.set(rawDeck.id, copy);
				} else {
					const seen = new Set(existingDeck.propositionIds);
					for (const pid of incPropIds) {
						if (!seen.has(pid)) {
							existingDeck.propositionIds.push(pid);
							seen.add(pid);
						}
					}
				}
			}

			// Merge reviews & batches deduplicating by id/timestamp key
			const reviewKey = (r: Record<string, unknown>) =>
				typeof r.id === "string" ? r.id : `${String(r.at ?? "")}:${String(r.propositionId ?? "")}:${String(r.cueId ?? "")}`;
			const existingReviews = Array.isArray(existing.reviews) ? (existing.reviews as Array<Record<string, unknown>>) : [];
			const incomingReviews = Array.isArray(incoming.reviews) ? (incoming.reviews as Array<Record<string, unknown>>) : [];
			const seenReviews = new Set(existingReviews.map(reviewKey));
			const mergedReviews = [...existingReviews];
			for (const r of incomingReviews) {
				if (!r || typeof r !== "object") continue;
				const key = reviewKey(r);
				if (!seenReviews.has(key)) {
					seenReviews.add(key);
					mergedReviews.push(r);
				}
			}

			const existingBatches = Array.isArray(existing.batches) ? (existing.batches as Array<Record<string, unknown>>) : [];
			const incomingBatches = Array.isArray(incoming.batches) ? (incoming.batches as Array<Record<string, unknown>>) : [];
			const seenBatches = new Set(existingBatches.map((b) => String(b.id ?? "")));
			const mergedBatches = [...existingBatches];
			for (const b of incomingBatches) {
				if (!b || typeof b !== "object" || typeof b.id !== "string") continue;
				if (!seenBatches.has(b.id)) {
					seenBatches.add(b.id);
					mergedBatches.push(b);
				}
			}

			const mergedFileSources = {
				...((incoming.fileSources && typeof incoming.fileSources === "object") ? (incoming.fileSources as Record<string, unknown>) : {}),
				...((existing.fileSources && typeof existing.fileSources === "object") ? (existing.fileSources as Record<string, unknown>) : {}),
			};
			const existingRev = typeof existing.revision === "number" ? existing.revision : 0;
			const incomingRev = typeof incoming.revision === "number" ? incoming.revision : 0;
			const reveals = new Map<string, { competencyId: string; at: number }>();
			for (const list of [existing.solutionReveals, incoming.solutionReveals]) {
				if (!Array.isArray(list)) continue;
				for (const item of list) {
					if (typeof item?.competencyId === "string" && Number.isFinite(item.at)) {
						reveals.set(`${item.competencyId}:${item.at}`, item);
					}
				}
			}
			const merged = {
				...existing,
				...(reveals.size ? { solutionReveals: [...reveals.values()] } : {}),
				revision: existingRev,
				decks: mergedDecks,
				propositions: mergedProps,
				reviews: mergedReviews,
				batches: mergedBatches,
				...(Object.keys(mergedFileSources).length > 0 ? { fileSources: mergedFileSources } : {}),
			};
			if (JSON.stringify(merged) === JSON.stringify(existing)) return { mergedText: existingBytes.toString("utf8"), addedOrUpdated: 0 };
			merged.revision = Math.max(existingRev, incomingRev) + 1;
			return { mergedText: JSON.stringify(merged), addedOrUpdated };
		}

		// Legacy / simple { cards: [...] } shape fallback
		if (Array.isArray(existing.cards) && Array.isArray(incoming.cards)) {
			const byId = new Map<string, Record<string, unknown>>();
			const order: string[] = [];
			for (const c of existing.cards) {
				if (c && typeof c === "object" && typeof (c as Record<string, unknown>).id === "string") {
					const id = (c as Record<string, unknown>).id as string;
					byId.set(id, c as Record<string, unknown>);
					order.push(id);
				}
			}
			let addedOrUpdated = 0;
			for (const c of incoming.cards) {
				if (!c || typeof c !== "object" || typeof (c as Record<string, unknown>).id !== "string") continue;
				const card = c as Record<string, unknown>;
				const id = card.id as string;
				const prev = byId.get(id);
				if (!prev) {
					byId.set(id, card);
					order.push(id);
					addedOrUpdated++;
				} else {
					const prevAt = Date.parse(String(prev.updatedAt ?? prev.lastReviewedAt ?? prev.createdAt ?? ""));
					const nextAt = Date.parse(String(card.updatedAt ?? card.lastReviewedAt ?? card.createdAt ?? ""));
					if (Number.isFinite(nextAt) && (!Number.isFinite(prevAt) || nextAt > prevAt)) {
						byId.set(id, card);
						addedOrUpdated++;
					}
				}
			}
			const merged = { ...existing, cards: order.map((id) => byId.get(id)!) };
			return { mergedText: `${JSON.stringify(merged, null, "\t")}\n`, addedOrUpdated };
		}
	} catch {
		/* fall through */
	}
	return { mergedText: existingBytes.toString("utf8"), addedOrUpdated: 0 };
}
