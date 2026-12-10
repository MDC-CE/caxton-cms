import { afterEach, describe, expect, it, vi } from "vitest";
import { makeFakeEmbedder, makeFakeQdrant } from "./test-helpers/fake-qdrant";

const logged = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock("./logger", () => ({ child: () => logged, default: logged }));

describe("searchChunks (SPEC-CAT2 E1, I8)", () => {
  afterEach(async () => {
    const { __setVectorSearchTestDoubles } = await import("./vector-search");
    __setVectorSearchTestDoubles(null);
    vi.clearAllMocks();
  });

  it("E1: a missing chunk collection gives no hits and no error log", async () => {
    const { __setVectorSearchTestDoubles, searchChunks } = await import("./vector-search");
    __setVectorSearchTestDoubles({ client: makeFakeQdrant(), embedder: makeFakeEmbedder().embedder });
    await expect(searchChunks("tax", ["1158739"])).resolves.toEqual([]);
    expect(logged.error).not.toHaveBeenCalled();
  });

  it("logs a real failure as an error", async () => {
    const { __setVectorSearchTestDoubles, searchChunks } = await import("./vector-search");
    const client = makeFakeQdrant();
    (client as unknown as { search: () => Promise<never> }).search = async () => {
      throw new Error("boom");
    };
    __setVectorSearchTestDoubles({ client, embedder: makeFakeEmbedder().embedder });
    await expect(searchChunks("tax", ["1158739"])).resolves.toEqual([]);
    expect(logged.error).toHaveBeenCalledTimes(1);
  });
});
