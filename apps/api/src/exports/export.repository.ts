import type { PrismaClient } from "@flowgraph/db";

/**
 * Export persistence — read-only.
 *
 * One query: a set in running order, with what each track needs to become a
 * crate entry. Prisma appears here and nowhere above (ADR-0008), and the
 * workspace is part of the `WHERE` (plan §16.2) — a set id from another
 * workspace reads as "not found", never as someone else's running order.
 */

export interface ExportSetItem {
  readonly trackId: string;
  readonly title: string;
  readonly artist: string;
  /** Set for a streaming entry; see `Track.sourceProvider`. */
  readonly sourceProvider: string | null;
  readonly localFile: {
    /** Volume-relative, exactly as Serato stored it — what a crate references. */
    readonly seratoPath: string;
    /** Absolute on this machine; used only to check the file is still there. */
    readonly canonicalPath: string;
  } | null;
}

export interface ExportSet {
  readonly id: string;
  readonly name: string;
  readonly items: readonly ExportSetItem[];
}

export class ExportRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findSetForExport(workspaceId: string, setId: string): Promise<ExportSet | null> {
    const set = await this.prisma.set.findFirst({
      where: { id: setId, workspaceId },
      select: {
        id: true,
        name: true,
        items: {
          // `rank` is a total order within a set (unique per set), so this is
          // the running order exactly as the timeline shows it.
          orderBy: { rank: "asc" },
          select: {
            trackId: true,
            track: {
              select: {
                title: true,
                artist: true,
                sourceProvider: true,
                localFile: { select: { seratoPath: true, canonicalPath: true } },
              },
            },
          },
        },
      },
    });

    if (!set) return null;

    return {
      id: set.id,
      name: set.name,
      items: set.items.map((item) => ({
        trackId: item.trackId,
        title: item.track.title,
        artist: item.track.artist,
        sourceProvider: item.track.sourceProvider,
        localFile: item.track.localFile,
      })),
    };
  }
}
