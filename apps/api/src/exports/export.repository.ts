import type { PrismaClient } from "@flowgraph/db";

/**
 * Export persistence — read-only.
 *
 * A set — live, or one published version of it — in running order, with what
 * each track needs to become a crate entry. Prisma appears here and nowhere
 * above (ADR-0008), and the workspace is part of every `WHERE` (plan §16.2) —
 * a set or version from another workspace reads as "not found", never as
 * someone else's running order.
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

type LocalFileRef = NonNullable<ExportSetItem["localFile"]>;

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

  /**
   * A published version, in its frozen running order.
   *
   * Title and artist are the snapshot's — what was published. The file is the
   * track's file *now*: the snapshot records which track was played, not where
   * this machine keeps it, and a drive remounted or a library re-imported
   * since should not leave the crate pointing at a stale path.
   *
   * The snapshot's `trackId` is deliberately not a foreign key (a version
   * outlives its tracks), so a track that no longer exists has no file and is
   * left out like any other file-less entry. A soft-deleted track still has a
   * row and still resolves: the version is the plan that was played.
   */
  async findVersionForExport(
    workspaceId: string,
    setId: string,
    number: number,
  ): Promise<ExportSet | null> {
    const version = await this.prisma.setVersion.findFirst({
      where: { setId, workspaceId, number },
      select: {
        setId: true,
        name: true,
        items: {
          orderBy: { position: "asc" },
          select: { trackId: true, title: true, artist: true, source: true },
        },
      },
    });

    if (!version) return null;

    const trackIds = [...new Set(version.items.map((item) => item.trackId))];
    const tracks =
      trackIds.length === 0
        ? []
        : await this.prisma.track.findMany({
            where: { workspaceId, id: { in: trackIds } },
            select: {
              id: true,
              sourceProvider: true,
              localFile: { select: { seratoPath: true, canonicalPath: true } },
            },
          });
    const live = new Map<string, { sourceProvider: string | null; localFile: LocalFileRef | null }>(
      tracks.map((track) => [track.id, track]),
    );

    return {
      id: version.setId,
      name: version.name,
      items: version.items.map((item) => {
        const track = live.get(item.trackId);
        return {
          trackId: item.trackId,
          title: item.title,
          artist: item.artist,
          // The live provider when the track still exists; otherwise what the
          // snapshot recorded, so a vanished streaming track still reads as one.
          sourceProvider:
            track?.sourceProvider ?? (item.source === "streaming" ? "streaming" : null),
          localFile: track?.localFile ?? null,
        };
      }),
    };
  }
}
