import { listErrorNotes, saveErrorNote } from "@/src/server";

export async function GET() {
	return Response.json(listErrorNotes(), {headers:{"Cache-Control":"no-store"}});
}

export async function POST(request:Request) {
	try {
		const note = saveErrorNote(await request.json());
		return note ? Response.json(note) : Response.json({error:"Entry changed. Reload before editing."},{status:409});
	} catch (error) {
		return Response.json({error:error instanceof Error ? error.message : "Invalid entry."},{status:400});
	}
}
