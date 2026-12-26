import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { listen } from "./safety";

type Rating = "ONE" | "TWO" | "THREE" | "FOUR" | "FIVE";
type ReviewSeed = { rating: Rating; excerpt: string; date: string; reply?: string };

interface Review {
  name: string;
  starRating: Rating;
  createTime: string;
  updateTime: string;
  comment: string;
  reviewReply?: { comment: string; updateTime: string };
  puts: number;
  hiddenRead: boolean;
  loseNextPut: boolean;
}

export async function startGoogleReplyServer(secret: string) {
  const locations = new Map<string, { placeId: string; reviews: Map<string, Review> }>();
  const server = createServer(async (request, response) => {
    const reply = (status: number, value: unknown = {}) => {
      response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value));
    };
    if (request.headers.authorization !== `Bearer ${secret}`) return reply(401);
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname.replace(/^\/fixture\/google-reply/, "");
    try {
      if (request.method === "GET" && pathname === "/v1/accounts") {
        return reply(200, { accounts: [{ name: "accounts/fixture" }] });
      }
      if (request.method === "GET" && pathname === "/v1/accounts/fixture/locations") {
        return reply(200, { locations: [...locations].map(([id, row]) => ({ name: `locations/${id}`, metadata: { placeId: row.placeId } })) });
      }
      const target = /^\/v4\/accounts\/fixture\/locations\/([\w-]+)\/reviews(?:\/([\w-]+))?(\/reply)?$/.exec(pathname);
      if (!target) return reply(404);
      const location = locations.get(target[1]);
      if (!location) return reply(404);
      if (!target[2] && request.method === "GET") return reply(200, { reviews: [...location.reviews.values()].map(resource) });
      const review = location.reviews.get(target[2]);
      if (!review) return reply(404);
      if (request.method === "GET" && !target[3]) {
        if (review.hiddenRead && review.puts > 0) {
          review.hiddenRead = false;
          const { reviewReply: _reply, ...body } = resource(review);
          return reply(200, body);
        }
        return reply(200, resource(review));
      }
      if (request.method !== "PUT" || !target[3]) return reply(405);
      review.puts += 1;
      if (review.reviewReply) return reply(409);
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of request) {
        const received = Buffer.from(chunk);
        bytes += received.length;
        if (bytes > 16_384) return reply(413);
        chunks.push(received);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { comment?: unknown };
      if (typeof input.comment !== "string" || !input.comment || Buffer.byteLength(input.comment) > 4096) return reply(400);
      review.reviewReply = { comment: input.comment, updateTime: new Date().toISOString() };
      if (review.loseNextPut) {
        review.loseNextPut = false;
        response.destroy();
        return;
      }
      return reply(200, review.reviewReply);
    } catch {
      return reply(400);
    }
  });
  function resource(review: Review) {
    return {
      name: review.name, starRating: review.starRating, createTime: review.createTime,
      updateTime: review.updateTime, comment: review.comment, reviewReply: review.reviewReply,
    };
  }
  const url = await listen(server);
  return {
    url,
    seed(placeId: string, seeds: ReviewSeed[]) {
      const locationId = randomUUID();
      const reviews = new Map<string, Review>();
      locations.set(locationId, { placeId, reviews });
      const rows = seeds.map(seed => {
        const id = randomUUID();
        const name = `accounts/fixture/locations/${locationId}/reviews/${id}`;
        const row: Review = {
          name, starRating: seed.rating, comment: seed.excerpt, createTime: seed.date, updateTime: seed.date,
          puts: 0, hiddenRead: false, loseNextPut: false,
          ...(seed.reply ? { reviewReply: { comment: seed.reply, updateTime: seed.date } } : {}),
        };
        reviews.set(id, row);
        return row;
      });
      return {
        locationName: `locations/${locationId}`,
        reviews: rows.map(review => ({
          name: review.name,
          changeRating(rating: Rating) { review.starRating = rating; review.updateTime = new Date().toISOString(); },
          loseResponse() { review.loseNextPut = true; review.hiddenRead = true; },
          sends: () => review.puts,
        })),
      };
    },
    stop: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
