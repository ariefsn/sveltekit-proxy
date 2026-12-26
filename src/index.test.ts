import { isHttpError } from "@sveltejs/kit";
import { describe, expect, it, vi } from "vitest";
import { handleProxy } from "./index";

const TARGET = "https://upstream.example";

const fakeFetchOk = () => vi.fn<typeof fetch>(async () => new Response("ok"));

function makeEvent(path = "/api/users", origin = "https://app.example", init: RequestInit = {}) {
  return {
    url: new URL(`${origin}${path}`),
    request: new Request(`${origin}${path}`, { method: "GET", ...init }),
    getClientAddress: () => "203.0.113.7",
  } as Parameters<ReturnType<typeof handleProxy>>[0]["event"];
}

const noopResolve = (async () => new Response()) as Parameters<ReturnType<typeof handleProxy>>[0]["resolve"];

function invoke(handle: ReturnType<typeof handleProxy>, event = makeEvent()) {
  return handle({ event, resolve: noopResolve });
}

describe("handleProxy", () => {
  describe("URL construction", () => {
    it("forwards path and query to target", async () => {
      const fakeFetch = fakeFetchOk();
      const handle = handleProxy({ target: TARGET, fetch: fakeFetch });

      await invoke(handle, makeEvent("/api/users?id=1"));

      const calledUrl = fakeFetch.mock.calls[0]?.[0] as unknown as URL;
      expect(calledUrl.toString()).toBe(`${TARGET}/api/users?id=1`);
    });

    it("applies rewrite() to the path", async () => {
      const fakeFetch = fakeFetchOk();
      const handle = handleProxy({
        target: TARGET,
        rewrite: (p) => p.replace(/^\/api/, ""),
        fetch: fakeFetch,
      });

      await invoke(handle, makeEvent("/api/users"));

      expect((fakeFetch.mock.calls[0][0] as URL).pathname).toBe("/users");
    });
  });

  describe("staying on the target", () => {
    const strip = (p: string) => p.replace("/api", "");
    const send = async (path: string, target = TARGET, rewrite: ((p: string) => string) | undefined = strip) => {
      const fakeFetch = fakeFetchOk();
      await invoke(handleProxy({ target, rewrite, fetch: fakeFetch }), makeEvent(path));
      return String(fakeFetch.mock.calls[0][0]);
    };

    it.each([
      ["/api/users", "/users"],
      ["/api/users?a=1&b=%20x", "/users?a=1&b=%20x"],
      ["/api", "/"],
      ["/api?q=1", "/?q=1"],
      ["/api/a%2Fb", "/a%2Fb"],
      ["/api/user@mail.example", "/user@mail.example"],
    ])("forwards %s", async (path, expected) => {
      expect(await send(path)).toBe(`${TARGET}${expected}`);
    });

    it.each([
      ["/api@evil.example/x", "/@evil.example/x"],
      ["/api:pass@evil.example/x", "/:pass@evil.example/x"],
      ["/api.evil.example/x", "/.evil.example/x"],
      ["/api:8080/x", "/:8080/x"],
      ["/api//evil.example/x", "//evil.example/x"],
      ["/apiary", "/ary"],
    ])("cannot be sent to another host with %s", async (path, expected) => {
      expect(await send(path)).toBe(`${TARGET}${expected}`);
    });

    it.each([
      ["https://upstream.example/v1", "/api/users", "https://upstream.example/v1/users"],
      ["https://upstream.example/v1/", "/api/users", "https://upstream.example/v1/users"],
      ["https://upstream.example/v1", "/api", "https://upstream.example/v1"],
      ["https://upstream.example/", "/api/users", "https://upstream.example/users"],
      ["http://localhost:3000", "/api/users", "http://localhost:3000/users"],
    ])("joins target %s and %s", async (target, path, expected) => {
      expect(await send(path, target)).toBe(expected);
    });

    it("adds the slash when rewrite leaves it out", async () => {
      expect(await send("/api/users", "https://upstream.example/v1/", () => "users")).toBe(
        "https://upstream.example/v1/users",
      );
    });

    it.each(["/api../admin", "/api..", "/api../v10/x"])("throws 400 when %s leaves the target's path", async (path) => {
      const fakeFetch = fakeFetchOk();
      const handle = handleProxy({ target: "https://upstream.example/v1", rewrite: strip, fetch: fakeFetch });

      await expect(invoke(handle, makeEvent(path))).rejects.toSatisfy((err) => isHttpError(err, 400));
      expect(fakeFetch).not.toHaveBeenCalled();
    });
  });

  describe("passing requests and responses through", () => {
    it.each([200, 201, 404, 422, 500])("keeps status %i and calls onResponse, not onError", async (status) => {
      const onResponse = vi.fn();
      const onError = vi.fn();
      const upstream = new Response("body", { status });
      const handle = handleProxy({ target: TARGET, fetch: async () => upstream, onResponse, onError });

      expect(await invoke(handle)).toBe(upstream);
      expect(onResponse).toHaveBeenCalledOnce();
      expect(onError).not.toHaveBeenCalled();
    });

    it("keeps method, headers and body with every request option on", async () => {
      const fakeFetch = fakeFetchOk();
      const handle = handleProxy({
        target: TARGET, fetch: fakeFetch, redirect: "manual", forwardedHeaders: true, timeout: 1000,
      });
      const init = { method: "PUT", body: "payload", headers: { authorization: "Bearer t" } };

      await invoke(handle, makeEvent("/api", "https://app.example", init));

      const sent = fakeFetch.mock.calls[0][1] as Request;
      expect(sent.method).toBe("PUT");
      expect(sent.headers.get("authorization")).toBe("Bearer t");
      expect(sent.redirect).toBe("manual");
      expect(await sent.text()).toBe("payload");
    });

    it("adds no X-Forwarded headers by default", async () => {
      const fakeFetch = fakeFetchOk();
      await invoke(handleProxy({ target: TARGET, fetch: fakeFetch }));

      expect([...(fakeFetch.mock.calls[0][1] as Request).headers.keys()]).toEqual([]);
    });

    it("streams chunks as they arrive", async () => {
      let send!: (text: string) => void;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          send = (text) => controller.enqueue(new TextEncoder().encode(text));
        },
      });
      const headers = { "content-type": "text/event-stream" };
      const handle = handleProxy({ target: TARGET, fetch: async () => new Response(body, { headers }), timeout: 5 });

      const reader = (await invoke(handle)).body!.getReader();
      const read = async () => new TextDecoder().decode((await reader.read()).value);

      send("data: 1\n\n");
      expect(await read()).toBe("data: 1\n\n");
      await new Promise((r) => setTimeout(r, 20)); // well past the timeout
      send("data: 2\n\n");
      expect(await read()).toBe("data: 2\n\n");
    });
  });

  describe("origin guard", () => {
    it("throws 403 when origin is set and does not match", async () => {
      const handle = handleProxy({
        target: TARGET,
        origin: "https://allowed.example",
        fetch: vi.fn(),
      });

      await expect(invoke(handle, makeEvent("/api", "https://evil.example"))).rejects.toSatisfy(
        (err) => isHttpError(err, 403),
      );
    });

    it("allows the request when origin matches", async () => {
      const fakeFetch = fakeFetchOk();
      const handle = handleProxy({
        target: TARGET,
        origin: "https://app.example",
        fetch: fakeFetch,
      });

      await invoke(handle);

      expect(fakeFetch).toHaveBeenCalledOnce();
    });
  });

  describe("origin guard with an Origin header", () => {
    const from = (value: string) => makeEvent("/api", "https://app.example", { headers: { origin: value } });

    it.each(["https://evil.example", "null"])("throws 403 for %s", async (value) => {
      const fakeFetch = fakeFetchOk();
      const handle = handleProxy({ target: TARGET, origin: "https://app.example", fetch: fakeFetch });

      await expect(invoke(handle, from(value))).rejects.toSatisfy((err) => isHttpError(err, 403));
      expect(fakeFetch).not.toHaveBeenCalled();
    });

    it("allows the app's own origin", async () => {
      const handle = handleProxy({ target: TARGET, origin: "https://app.example", fetch: fakeFetchOk() });

      expect((await invoke(handle, from("https://app.example"))).status).toBe(200);
    });

    it("ignores the header when origin is not set", async () => {
      const handle = handleProxy({ target: TARGET, fetch: fakeFetchOk() });

      expect((await invoke(handle, from("https://evil.example"))).status).toBe(200);
    });
  });

  describe("compressed responses", () => {
    const upstream = (encoding: string, body: BodyInit | null = "decoded") =>
      new Response(body, { status: 201, headers: { "content-encoding": encoding, "content-length": "3", "x-keep": "1" } });

    it.each(["gzip", "br", "deflate, gzip"])("drops the stale headers for %s", async (encoding) => {
      const handle = handleProxy({ target: TARGET, fetch: async () => upstream(encoding) });

      const result = await invoke(handle);

      expect(result.headers.has("content-encoding")).toBe(false);
      expect(result.headers.has("content-length")).toBe(false);
      expect(result.headers.get("x-keep")).toBe("1");
      expect(result.status).toBe(201);
      expect(await result.text()).toBe("decoded");
    });

    it("keeps the headers for encodings fetch does not decode, and without a body", async () => {
      for (const response of [upstream("custom"), upstream("gzip", null)]) {
        const handle = handleProxy({ target: TARGET, fetch: async () => response });
        expect(await invoke(handle)).toBe(response);
      }
    });
  });

  describe("cookieDomain", () => {
    const withCookies = async () => {
      const headers = new Headers();
      headers.append("set-cookie", "sid=1; Domain=upstream.example; Path=/");
      headers.append("set-cookie", "theme=dark; Path=/");
      return new Response("ok", { headers });
    };

    it("replaces the domain, and leaves cookies without one alone", async () => {
      const handle = handleProxy({ target: TARGET, fetch: withCookies, cookieDomain: "app.example" });

      expect((await invoke(handle)).headers.getSetCookie()).toEqual([
        "sid=1; Domain=app.example; Path=/",
        "theme=dark; Path=/",
      ]);
    });

    it("keeps the domain by default", async () => {
      const handle = handleProxy({ target: TARGET, fetch: withCookies });

      expect((await invoke(handle)).headers.getSetCookie()[0]).toBe("sid=1; Domain=upstream.example; Path=/");
    });

    it("matches Domain in any case, and only the attribute", async () => {
      const headers = { "set-cookie": "domain=keep; Path=/; domain=.upstream.example; Secure" };
      const handle = handleProxy({
        target: TARGET, fetch: async () => new Response("ok", { headers }), cookieDomain: false,
      });

      expect((await invoke(handle)).headers.getSetCookie()).toEqual(["domain=keep; Path=/; Secure"]);
    });

    it("removes the domain when false", async () => {
      const handle = handleProxy({ target: TARGET, fetch: withCookies, cookieDomain: false });

      expect((await invoke(handle)).headers.getSetCookie()).toEqual(["sid=1; Path=/", "theme=dark; Path=/"]);
    });
  });

  describe("redirect", () => {
    it("sets the redirect mode of the outgoing request", async () => {
      const fakeFetch = fakeFetchOk();
      await invoke(handleProxy({ target: TARGET, fetch: fakeFetch, redirect: "manual" }));

      expect((fakeFetch.mock.calls[0][1] as Request).redirect).toBe("manual");
    });
  });

  describe("forwardedHeaders", () => {
    const spoofed = () =>
      makeEvent("/api", "https://app.example", {
        method: "POST",
        body: "payload",
        headers: { "x-forwarded-for": "1.1.1.1" },
      });

    it("overwrites the client's values and keeps method and body", async () => {
      const fakeFetch = fakeFetchOk();
      await invoke(handleProxy({ target: TARGET, fetch: fakeFetch, forwardedHeaders: true }), spoofed());

      const sent = fakeFetch.mock.calls[0][1] as Request;
      expect(sent.headers.get("x-forwarded-for")).toBe("203.0.113.7");
      expect(sent.headers.get("x-forwarded-host")).toBe("app.example");
      expect(sent.headers.get("x-forwarded-proto")).toBe("https");
      expect(sent.method).toBe("POST");
      expect(await sent.text()).toBe("payload");
    });

    const forwardedIp = async (
      forwardedHeaders: Parameters<typeof handleProxy>[0]["forwardedHeaders"],
      headers: Record<string, string>,
    ) => {
      const fakeFetch = fakeFetchOk();
      await invoke(
        handleProxy({ target: TARGET, fetch: fakeFetch, forwardedHeaders }),
        makeEvent("/api", "https://app.example", { headers }),
      );
      return (fakeFetch.mock.calls[0][1] as Request).headers.get("x-forwarded-for");
    };

    it("reads the client IP from ipHeader", async () => {
      const headers = { "cf-connecting-ip": "198.51.100.1", "x-forwarded-for": "1.1.1.1" };
      expect(await forwardedIp({ ipHeader: "CF-Connecting-IP" }, headers)).toBe("198.51.100.1");
    });

    it("counts trustedProxies from the right of X-Forwarded-For", async () => {
      const headers = { "x-forwarded-for": "1.1.1.1, 198.51.100.1, 10.0.0.2" };
      expect(await forwardedIp({ trustedProxies: 1 }, headers)).toBe("10.0.0.2");
      expect(await forwardedIp({ trustedProxies: 2 }, headers)).toBe("198.51.100.1");
    });

    it("falls back to getClientAddress() when the header is missing or too short", async () => {
      expect(await forwardedIp({ ipHeader: "x-real-ip" }, {})).toBe("203.0.113.7");
      expect(await forwardedIp({ trustedProxies: 1 }, {})).toBe("203.0.113.7");
      expect(await forwardedIp({ trustedProxies: 2 }, { "x-forwarded-for": "1.1.1.1" })).toBe("203.0.113.7");
    });

    it("rejects settings that would trust the client", async () => {
      for (const trustedProxies of [0, -1, 1.5, NaN]) {
        await expect(forwardedIp({ trustedProxies }, {})).rejects.toThrow("trustedProxies");
      }
      await expect(forwardedIp({ ipHeader: "X-Forwarded-For" }, {})).rejects.toThrow("trustedProxies");
    });
  });

  describe("timeout", () => {
    const hangingFetch: typeof fetch = (_url, init) =>
      new Promise((_, reject) => {
        const { signal } = init as Request;
        signal.addEventListener("abort", () => reject(signal.reason));
      });

    it("throws 504 when the upstream does not respond in time", async () => {
      const handle = handleProxy({ target: TARGET, fetch: hangingFetch, timeout: 5 });

      await expect(invoke(handle)).rejects.toSatisfy((err) => isHttpError(err, 504));
    });

    it("throws 504 even if a custom fetch ignores the abort signal", async () => {
      const handle = handleProxy({ target: TARGET, fetch: () => new Promise(() => {}), timeout: 5 });

      await expect(invoke(handle)).rejects.toSatisfy((err) => isHttpError(err, 504));
    });

    it("throws the Error returned by onError instead of 504", async () => {
      const replacement = new Error("too slow");
      const handle = handleProxy({ target: TARGET, fetch: hangingFetch, timeout: 5, onError: () => replacement });

      await expect(invoke(handle)).rejects.toBe(replacement);
    });

    it("keeps other errors as they are", async () => {
      const boom = new Error("connection refused");
      const handle = handleProxy({ target: TARGET, fetch: async () => { throw boom; }, timeout: 1000 });

      await expect(invoke(handle)).rejects.toBe(boom);
    });

    it("does not turn a client disconnect into a 504", async () => {
      const client = new AbortController();
      const handle = handleProxy({ target: TARGET, fetch: hangingFetch, timeout: 1000 });
      const pending = invoke(handle, makeEvent("/api", "https://app.example", { signal: client.signal }));
      setTimeout(() => client.abort(), 5);

      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    });

    it("lets onError recover from a timeout", async () => {
      const onError = vi.fn(() => new Response("fallback", { status: 503 }));
      const handle = handleProxy({ target: TARGET, fetch: hangingFetch, timeout: 5, onError });

      expect((await invoke(handle)).status).toBe(503);
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.objectContaining({ name: "TimeoutError" }) }),
      );
    });

    it("does not abort once the response has started", async () => {
      const fakeFetch = fakeFetchOk();
      await invoke(handleProxy({ target: TARGET, fetch: fakeFetch, timeout: 5 }));
      await new Promise((r) => setTimeout(r, 20));

      expect((fakeFetch.mock.calls[0][1] as Request).signal.aborted).toBe(false);
    });
  });

  describe("onRequest", () => {
    it("forwards the modified Request when callback returns one", async () => {
      const fakeFetch = fakeFetchOk();
      const handle = handleProxy({
        target: TARGET,
        fetch: fakeFetch,
        onRequest: ({ request }) => {
          const headers = new Headers(request.headers);
          headers.set("x-injected", "yes");
          return new Request(request, { headers });
        },
      });

      await invoke(handle);

      const forwarded = fakeFetch.mock.calls[0][1] as Request;
      expect(forwarded.headers.get("x-injected")).toBe("yes");
    });

    it("forwards the original Request when callback returns void", async () => {
      const fakeFetch = fakeFetchOk();
      const event = makeEvent();
      const handle = handleProxy({
        target: TARGET,
        fetch: fakeFetch,
        onRequest: () => {
          // observe-only
        },
      });

      await invoke(handle, event);

      expect(fakeFetch.mock.calls[0][1]).toBe(event.request);
    });

    it("awaits async return values", async () => {
      const fakeFetch = fakeFetchOk();
      const handle = handleProxy({
        target: TARGET,
        fetch: fakeFetch,
        onRequest: async ({ request }) => {
          await new Promise((r) => setTimeout(r, 1));
          const headers = new Headers(request.headers);
          headers.set("x-async", "true");
          return new Request(request, { headers });
        },
      });

      await invoke(handle);

      const forwarded = fakeFetch.mock.calls[0][1] as Request;
      expect(forwarded).toBeInstanceOf(Request);
      expect(forwarded.headers.get("x-async")).toBe("true");
    });
  });

  describe("onResponse", () => {
    it("returns the original response when callback returns void", async () => {
      const upstream = new Response("upstream body");
      const handle = handleProxy({
        target: TARGET,
        fetch: async () => upstream,
        onResponse: () => {
          // observe-only
        },
      });

      const result = await invoke(handle);

      expect(result).toBe(upstream);
    });

    it("returns the modified response when callback returns one", async () => {
      const upstream = new Response("upstream body", {
        headers: { "set-cookie": "sid=abc; Domain=upstream.example; Path=/" },
      });
      const handle = handleProxy({
        target: TARGET,
        fetch: async () => upstream,
        onResponse: ({ response }) => {
          const cookies = response.headers.getSetCookie();
          const headers = new Headers(response.headers);
          headers.delete("set-cookie");
          for (const c of cookies) {
            headers.append("set-cookie", c.replace(/;\s*Domain=[^;]+/i, ""));
          }
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        },
      });

      const result = await invoke(handle);

      expect(result).not.toBe(upstream);
      const cookie = result.headers.get("set-cookie") ?? "";
      expect(cookie).not.toMatch(/Domain=/i);
      expect(cookie).toContain("sid=abc");
    });

    it("passes duration to the callback", async () => {
      const onResponse = vi.fn();
      const handle = handleProxy({
        target: TARGET,
        fetch: async () => new Response("ok"),
        onResponse,
      });

      await invoke(handle);

      expect(onResponse).toHaveBeenCalledOnce();
      const arg = onResponse.mock.calls[0][0];
      expect(typeof arg.duration).toBe("number");
      expect(arg.duration).toBeGreaterThanOrEqual(0);
    });

    it("awaits async return values", async () => {
      const handle = handleProxy({
        target: TARGET,
        fetch: async () => new Response("upstream"),
        onResponse: async () => {
          await new Promise((r) => setTimeout(r, 1));
          return new Response("rewritten");
        },
      });

      const result = await invoke(handle);

      expect(await result.text()).toBe("rewritten");
    });
  });

  describe("onError", () => {
    it("rethrows the original error when callback returns void", async () => {
      const boom = new Error("upstream down");
      const handle = handleProxy({
        target: TARGET,
        fetch: async () => {
          throw boom;
        },
        onError: () => {
          // observe-only
        },
      });

      await expect(invoke(handle)).rejects.toBe(boom);
    });

    it("recovers with the returned Response", async () => {
      const fallback = new Response("fallback", { status: 503 });
      const handle = handleProxy({
        target: TARGET,
        fetch: async () => {
          throw new Error("upstream down");
        },
        onError: () => fallback,
      });

      const result = await invoke(handle);

      expect(result).toBe(fallback);
      expect(result.status).toBe(503);
    });

    it("throws the replacement Error when callback returns one", async () => {
      const replacement = new Error("clean message");
      const handle = handleProxy({
        target: TARGET,
        fetch: async () => {
          throw new Error("ugly upstream stack");
        },
        onError: () => replacement,
      });

      await expect(invoke(handle)).rejects.toBe(replacement);
    });

    it("awaits async return values", async () => {
      const handle = handleProxy({
        target: TARGET,
        fetch: async () => {
          throw new Error("upstream down");
        },
        onError: async () => {
          await new Promise((r) => setTimeout(r, 1));
          return new Response("async fallback", { status: 502 });
        },
      });

      const result = await invoke(handle);

      expect(result.status).toBe(502);
      expect(await result.text()).toBe("async fallback");
    });

    it("rethrows the original error when no callback is provided", async () => {
      const boom = new Error("upstream down");
      const handle = handleProxy({
        target: TARGET,
        fetch: async () => {
          throw boom;
        },
      });

      await expect(invoke(handle)).rejects.toBe(boom);
    });
  });
});
