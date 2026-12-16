import { NextRequest, NextResponse } from "next/server";
import { ProjectAccessError, requireProjectSession } from "@/app/lib/project-access";
import { changeProjectRecurrence, RecurrenceEditError } from "@/app/lib/project-recurrence";
import { integerValue, ValidationError } from "@/app/lib/validation";

export async function POST(request: NextRequest, context: { params: Promise<{ projectId: string }> }) {
  try {
    const session = await requireProjectSession(request, "projects.write");
    const projectId = integerValue((await context.params).projectId, "Project");
    let body: unknown;
    try { body = await request.json(); } catch { return NextResponse.json({ error: "Enter a valid recurrence change." }, { status: 400 }); }
    await changeProjectRecurrence(projectId, session.organization.organizationId, body);
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof ProjectAccessError || error instanceof RecurrenceEditError) return NextResponse.json({
      error: error.message, ...(error instanceof RecurrenceEditError ? { conflicts: error.conflicts } : {}),
    }, { status: error.status });
    if (error instanceof ValidationError) return NextResponse.json({ error: "Choose a valid project." }, { status: 400 });
    console.error("Unable to change project recurrence", error);
    return NextResponse.json({ error: "Unable to confirm the recurrence update. Reload to check the current schedule before retrying." }, { status: 500 });
  }
}
