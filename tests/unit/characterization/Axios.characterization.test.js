// Characterization tests for lib/core/Axios.js (practical work #3).
// They pin down the CURRENT behaviour of the module, including behaviour that looks wrong;
// such cases are marked "ХАРАКТЕРИЗАЦІЯ: підозріло" and must not be "fixed" here.
import { describe, it, expect, vi, afterEach } from 'vitest';
import Axios from '../../../lib/core/Axios.js';
import AxiosError from '../../../lib/core/AxiosError.js';
import AxiosHeaders from '../../../lib/core/AxiosHeaders.js';
import defaults from '../../../lib/defaults/index.js';

const okResponse = (config) => ({ data: 'ok', status: 200, statusText: 'OK', headers: {}, config });

/** Axios instance with library defaults and a recording stub adapter (no network). */
function createClient(extraDefaults = {}) {
  const calls = [];
  const adapter = vi.fn((config) => {
    calls.push(config);
    return Promise.resolve(okResponse(config));
  });
  const client = new Axios({ ...defaults, adapter, ...extraDefaults });
  return { client, adapter, calls, lastConfig: () => calls[calls.length - 1] };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Axios constructor', () => {
  it('uses an empty object as defaults when no instance config is given', () => {
    const client = new Axios();
    expect(client.defaults).toEqual({});
  });

  it('creates separate request and response interceptor managers', () => {
    const client = new Axios({});
    expect(client.interceptors.request).not.toBe(client.interceptors.response);
    expect(typeof client.interceptors.request.use).toBe('function');
  });
});

describe('request(): arguments and method normalisation', () => {
  it('accepts a URL string as the first argument and defaults the method to "get"', async () => {
    const { client, lastConfig } = createClient();
    const res = await client.request('/users');
    expect(res.data).toBe('ok');
    expect(lastConfig().url).toBe('/users');
    expect(lastConfig().method).toBe('get');
  });

  it('lower-cases the method given in the request config', async () => {
    const { client, lastConfig } = createClient();
    await client.request({ url: '/x', method: 'PATCH' });
    expect(lastConfig().method).toBe('patch');
  });

  it('falls back to the method from instance defaults', async () => {
    const { client, lastConfig } = createClient({ method: 'PUT' });
    await client.request('/x');
    expect(lastConfig().method).toBe('put');
  });

  it('works without any arguments when baseURL is set', async () => {
    const { client, lastConfig } = createClient({ baseURL: 'http://api.test' });
    await client.request();
    expect(lastConfig().url).toBeUndefined();
    expect(lastConfig().method).toBe('get');
  });

  it('writes the URL string into the config object passed by the caller', async () => {
    // ХАРАКТЕРИЗАЦІЯ: підозріло — вхідний об'єкт користувача змінюється (додається url),
    // хоча правила проєкту забороняють мутувати конфігурацію на місці.
    const { client } = createClient();
    const userConfig = { method: 'POST' };
    await client.request('/b', userConfig);
    expect(userConfig).toEqual({ method: 'POST', url: '/b' });
  });

  it('throws a raw TypeError (not AxiosError) for a non-string method', async () => {
    // ХАРАКТЕРИЗАЦІЯ: підозріло — некоректна опція дає TypeError замість AxiosError
    // з кодом ERR_BAD_OPTION_VALUE, як для інших опцій.
    const { client, adapter } = createClient();
    const err = await client.request({ url: '/a', method: 5 }).catch((e) => e);
    expect(err).toBeInstanceOf(TypeError);
    expect(err).not.toBeInstanceOf(AxiosError);
    expect(adapter).not.toHaveBeenCalled();
  });
});

describe('request(): option validation', () => {
  it('wraps a paramsSerializer function into { serialize }', async () => {
    const { client, lastConfig } = createClient();
    const serialize = () => 'q=1';
    await client.request({ url: '/a', paramsSerializer: serialize });
    expect(lastConfig().paramsSerializer).toEqual({ serialize });
  });

  it('rejects a paramsSerializer object with a non-function encode', async () => {
    const { client, adapter } = createClient();
    await expect(
      client.request({ url: '/a', paramsSerializer: { encode: 1 } })
    ).rejects.toMatchObject({
      code: AxiosError.ERR_BAD_OPTION_VALUE,
      message: 'option encode must be a function',
    });
    expect(adapter).not.toHaveBeenCalled();
  });

  it('keeps unknown keys of a paramsSerializer object', async () => {
    const { client, lastConfig } = createClient();
    await client.request({ url: '/a', paramsSerializer: { indexes: false } });
    expect(lastConfig().paramsSerializer).toEqual({ indexes: false });
  });

  it('ignores paramsSerializer: null', async () => {
    const { client, lastConfig } = createClient();
    await client.request({ url: '/a', paramsSerializer: null });
    expect(lastConfig().paramsSerializer).toBeNull();
  });

  it('rejects a non-boolean transitional option', async () => {
    const { client } = createClient();
    await expect(
      client.request({ url: '/a', transitional: { clarifyTimeoutError: 'yes' } })
    ).rejects.toMatchObject({ code: AxiosError.ERR_BAD_OPTION_VALUE });
  });

  it('rejects an unknown transitional option with ERR_BAD_OPTION', async () => {
    const { client } = createClient();
    await expect(client.request({ url: '/a', transitional: { foo: true } })).rejects.toMatchObject({
      code: AxiosError.ERR_BAD_OPTION,
      message: 'Unknown option foo',
    });
  });

  it('rejects transitional: null although paramsSerializer: null is accepted', async () => {
    // ХАРАКТЕРИЗАЦІЯ: підозріло — null для transitional (перевірка !== undefined) дає помилку,
    // а для paramsSerializer (перевірка != null) ігнорується: несиметрична обробка.
    const { client } = createClient();
    await expect(client.request({ url: '/a', transitional: null })).rejects.toMatchObject({
      code: AxiosError.ERR_BAD_OPTION_VALUE,
      message: 'options must be an object',
    });
  });

  it('warns about misspelled baseUrl and withXsrfToken but still sends the request', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client, adapter } = createClient();
    await client.request({ url: '/a', baseUrl: 'http://x', withXsrfToken: true });
    expect(warn).toHaveBeenCalledWith('baseUrl is likely a misspelling of baseURL');
    expect(warn).toHaveBeenCalledWith('withXsrfToken is likely a misspelling of withXSRFToken');
    expect(adapter).toHaveBeenCalledTimes(1);
  });
});

describe('request(): allowAbsoluteUrls resolution', () => {
  it('defaults to true', async () => {
    const { client, lastConfig } = createClient();
    await client.request('/a');
    expect(lastConfig().allowAbsoluteUrls).toBe(true);
  });

  it('takes the value from instance defaults', async () => {
    const { client, lastConfig } = createClient({ allowAbsoluteUrls: false });
    await client.request('/a');
    expect(lastConfig().allowAbsoluteUrls).toBe(false);
  });

  it('prefers the per-request value over instance defaults', async () => {
    const { client, lastConfig } = createClient({ allowAbsoluteUrls: false });
    await client.request({ url: '/a', allowAbsoluteUrls: true });
    expect(lastConfig().allowAbsoluteUrls).toBe(true);
  });
});

describe('request(): header flattening', () => {
  it('merges common and method-specific headers and drops all method buckets', async () => {
    const { client, lastConfig } = createClient();
    await client.request({
      url: '/a',
      method: 'post',
      headers: { common: { A: '1' }, post: { B: '2' }, get: { C: '3' }, X: 'y' },
    });
    const headers = lastConfig().headers;
    expect(headers).toBeInstanceOf(AxiosHeaders);
    expect(headers.get('A')).toBe('1');
    expect(headers.get('B')).toBe('2');
    expect(headers.get('X')).toBe('y');
    expect(headers.has('C')).toBe(false);
    expect(headers.has('post')).toBe(false);
    expect(headers.has('common')).toBe(false);
  });

  it('keeps a literal header whose name equals an HTTP method', async () => {
    const { client, lastConfig } = createClient();
    await client.request({ url: '/a', headers: { get: 'literal' } });
    expect(lastConfig().headers.get('get')).toBe('literal');
  });

  it('applies defaults.headers.post only to POST requests', async () => {
    const { client, lastConfig } = createClient();
    await client.request({ url: '/a', method: 'post' });
    expect(lastConfig().headers.get('Content-Type')).toBe('application/x-www-form-urlencoded');
    await client.request({ url: '/a', method: 'get' });
    expect(lastConfig().headers.get('Content-Type')).toBeUndefined();
  });

  it('treats a foreign object branded as AxiosHeaders as a header bucket', async () => {
    const { client, lastConfig } = createClient();
    const foreign = new AxiosHeaders({ 'X-Foreign': '1' });
    const branded = {
      [Symbol.toStringTag]: 'AxiosHeaders',
      [Symbol.iterator]: () => foreign[Symbol.iterator](),
      toJSON: () => foreign.toJSON(),
    };
    for (const m of ['set', 'get', 'has', 'delete', 'clear', 'normalize', 'concat', 'toString']) {
      branded[m] = (...args) => foreign[m](...args);
    }
    await client.request({ url: '/a', headers: { common: branded } });
    expect(lastConfig().headers.get('X-Foreign')).toBe('1');
    expect(lastConfig().headers.has('common')).toBe(false);
  });

  it('keeps a value whose brand probe throws as a literal header', async () => {
    const { client, lastConfig } = createClient();
    const hostile = new Proxy(
      {},
      {
        get(target, prop) {
          if (prop === Symbol.toStringTag) throw new Error('probe');
          if (prop === Symbol.toPrimitive) return () => 'literal-object';
          return undefined;
        },
        getOwnPropertyDescriptor(target, prop) {
          if (prop === Symbol.toStringTag) throw new Error('probe');
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
        getPrototypeOf: () => Array.prototype,
      }
    );
    await client.request({ url: '/a', headers: { get: hostile } });
    expect(lastConfig().headers.get('get')).toBe('literal-object');
  });
});

describe('request(): request interceptors', () => {
  it('runs request interceptors last-registered-first by default', async () => {
    const { client } = createClient();
    const order = [];
    client.interceptors.request.use((c) => (order.push(1), c));
    client.interceptors.request.use((c) => (order.push(2), c));
    await client.request('/a');
    expect(order).toEqual([2, 1]);
  });

  it('runs request interceptors first-registered-first when legacy ordering is off', async () => {
    const { client } = createClient();
    const order = [];
    client.interceptors.request.use((c) => (order.push(1), c));
    client.interceptors.request.use((c) => (order.push(2), c));
    await client.request({ url: '/a', transitional: { legacyInterceptorReqResOrdering: false } });
    expect(order).toEqual([1, 2]);
  });

  it('skips an interceptor whose runWhen returns false', async () => {
    const { client } = createClient();
    const skipped = vi.fn((c) => c);
    client.interceptors.request.use(skipped, null, { runWhen: (c) => c.url !== '/skip' });
    await client.request('/skip');
    expect(skipped).not.toHaveBeenCalled();
    await client.request('/run');
    expect(skipped).toHaveBeenCalledTimes(1);
  });

  it('passes the config returned by an asynchronous interceptor to the adapter', async () => {
    const { client, lastConfig } = createClient();
    client.interceptors.request.use(async (c) => ({ ...c, url: '/rewritten' }));
    await client.request('/a');
    expect(lastConfig().url).toBe('/rewritten');
  });

  it('dispatches synchronously when all request interceptors are synchronous', async () => {
    const { client, adapter } = createClient();
    client.interceptors.request.use((c) => c, null, { synchronous: true });
    const pending = client.request('/a');
    // with only synchronous interceptors the adapter is reached before the first await
    expect(adapter).toHaveBeenCalledTimes(1);
    await pending;
  });

  it('defers dispatch when at least one interceptor is asynchronous', async () => {
    const { client, adapter } = createClient();
    client.interceptors.request.use((c) => c, null, { synchronous: true });
    client.interceptors.request.use((c) => c);
    const pending = client.request('/a');
    expect(adapter).not.toHaveBeenCalled();
    await pending;
    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it('rejects with the error of a synchronous interceptor that has no onRejected', async () => {
    const { client, adapter } = createClient();
    const boom = new Error('boom');
    client.interceptors.request.use(
      () => {
        throw boom;
      },
      null,
      { synchronous: true }
    );
    await expect(client.request('/a')).rejects.toBe(boom);
    expect(adapter).not.toHaveBeenCalled();
  });

  it('sync interceptor: onRejected returning a value skips the remaining interceptors but still dispatches', async () => {
    // ХАРАКТЕРИЗАЦІЯ: підозріло — помилку "проковтнуто": значення onRejected ігнорується,
    // решта перехоплювачів не виконується, а запит іде з конфігурацією ДО помилки.
    const { client, adapter, lastConfig } = createClient();
    const later = vi.fn((c) => c);
    client.interceptors.request.use(later, null, { synchronous: true }); // runs second (LIFO)
    client.interceptors.request.use(
      () => {
        throw new Error('boom');
      },
      () => 'handled',
      { synchronous: true }
    );
    const res = await client.request('/a');
    expect(later).not.toHaveBeenCalled();
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(lastConfig().url).toBe('/a');
    expect(res.data).toBe('ok');
  });

  it('sync interceptor: onRejected returning a thenable delays dispatch until it settles', async () => {
    const { client, adapter } = createClient();
    let release;
    const gate = new Promise((r) => (release = r));
    client.interceptors.request.use(
      () => {
        throw new Error('boom');
      },
      () => gate,
      { synchronous: true }
    );
    const pending = client.request('/a');
    await Promise.resolve();
    expect(adapter).not.toHaveBeenCalled();
    release('ignored');
    await pending;
    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it('sync interceptor: onRejected is called with the Axios instance as this', async () => {
    const { client } = createClient();
    let self;
    client.interceptors.request.use(
      () => {
        throw new Error('boom');
      },
      function onRejected() {
        self = this;
      },
      { synchronous: true }
    );
    await client.request('/a');
    expect(self).toBe(client);
  });

  it('sync interceptor: an error thrown by onRejected rejects the request', async () => {
    const { client, adapter } = createClient();
    const second = new Error('second');
    client.interceptors.request.use(
      () => {
        throw new Error('first');
      },
      () => {
        throw second;
      },
      { synchronous: true }
    );
    await expect(client.request('/a')).rejects.toBe(second);
    expect(adapter).not.toHaveBeenCalled();
  });

  it('async interceptor: its own onRejected does NOT handle an error thrown by its onFulfilled', async () => {
    // ХАРАКТЕРИЗАЦІЯ: підозріло — для тієї ж пари (onFulfilled, onRejected) синхронний і
    // асинхронний режими поводяться протилежно (див. попередні тести з synchronous: true).
    const { client, adapter } = createClient();
    const onRejected = vi.fn(() => 'handled');
    client.interceptors.request.use(() => {
      throw new Error('boom');
    }, onRejected);
    await expect(client.request('/a')).rejects.toThrow('boom');
    expect(onRejected).not.toHaveBeenCalled();
    expect(adapter).not.toHaveBeenCalled();
  });

  it('converts a synchronous throw of dispatchRequest into a rejection (sync path)', async () => {
    // a nullish url with a built-in adapter makes dispatchRequest throw synchronously
    const client = new Axios({ ...defaults, adapter: 'fetch' });
    client.interceptors.request.use((c) => c, null, { synchronous: true });
    await expect(client.request({})).rejects.toMatchObject({ code: AxiosError.ERR_INVALID_URL });
  });
});

describe('request(): response interceptors', () => {
  it('runs response interceptors first-registered-first', async () => {
    const { client } = createClient();
    const order = [];
    client.interceptors.response.use((r) => (order.push(1), r));
    client.interceptors.response.use((r) => (order.push(2), r));
    await client.request('/a');
    expect(order).toEqual([1, 2]);
  });

  it('lets a response interceptor replace the response', async () => {
    const { client } = createClient();
    client.interceptors.response.use(() => 'replaced');
    await expect(client.request('/a')).resolves.toBe('replaced');
  });

  it('lets a response interceptor recover from an adapter error', async () => {
    const client = new Axios({ ...defaults, adapter: () => Promise.reject(new Error('net')) });
    client.interceptors.response.use(null, (err) => ({ recovered: err.message }));
    await expect(client.request('/a')).resolves.toEqual({ recovered: 'net' });
  });
});

describe('request(): error stack decoration', () => {
  it('rejects with the original adapter error object', async () => {
    const failure = new Error('adapter failure');
    const client = new Axios({ ...defaults, adapter: () => Promise.reject(failure) });
    await expect(client.request('/a')).rejects.toBe(failure);
  });

  it('appends the caller frames to the stack of an adapter error', async () => {
    const failure = new Error('adapter failure');
    const originalStack = failure.stack;
    const client = new Axios({ ...defaults, adapter: () => Promise.reject(failure) });
    await client.request('/a').catch(() => {});
    expect(failure.stack.startsWith(originalStack)).toBe(true);
    expect(failure.stack.length).toBeGreaterThan(originalStack.length);
  });

  it('fills in an empty stack', async () => {
    const failure = new Error('no stack');
    failure.stack = '';
    const client = new Axios({ ...defaults, adapter: () => Promise.reject(failure) });
    await client.request('/a').catch(() => {});
    expect(failure.stack).not.toBe('');
    expect(failure.stack).not.toMatch(/^Error/);
  });

  it('duplicates caller frames for an error thrown synchronously inside request()', async () => {
    // ХАРАКТЕРИЗАЦІЯ: підозріло — помилка вже містить кадр викликача (синхронний стек),
    // але перевірка дублювання порівнює його з асинхронним стеком ("at async ..."),
    // тому той самий кадр додається вдруге.
    const { client } = createClient();
    let thrown;
    client.interceptors.request.use(
      () => {
        thrown = new Error('sync');
        throw thrown;
      },
      null,
      { synchronous: true }
    );
    async function namedCallerForDedup() {
      await client.request('/a').catch(() => {});
    }
    await namedCallerForDedup();
    expect(thrown.stack.split('namedCallerForDedup').length - 1).toBe(2);
  });

  it('keeps caller frames before the "Caused by:" section of a wrapped error', async () => {
    const failure = AxiosError.from(new Error('low level'), 'ERR_X');
    const client = new Axios({ ...defaults, adapter: () => Promise.reject(failure) });
    async function namedCallerForCause() {
      await client.request('/a').catch(() => {});
    }
    await namedCallerForCause();
    const callerAt = failure.stack.indexOf('namedCallerForCause');
    const causeAt = failure.stack.indexOf('Caused by:');
    expect(callerAt).toBeGreaterThan(-1);
    expect(causeAt).toBeGreaterThan(callerAt);
  });

  it('uses new Error() when Error.captureStackTrace is unavailable', async () => {
    const original = Error.captureStackTrace;
    Error.captureStackTrace = undefined;
    try {
      const failure = new Error('x');
      failure.stack = undefined;
      const client = new Axios({ ...defaults, adapter: () => Promise.reject(failure) });
      await client.request('/a').catch(() => {});
      expect(typeof failure.stack).toBe('string');
    } finally {
      Error.captureStackTrace = original;
    }
  });

  it('passes non-Error rejections through unchanged', async () => {
    const client = new Axios({ ...defaults, adapter: () => Promise.reject('plain string') });
    await expect(client.request('/a')).rejects.toBe('plain string');
  });

  it('ignores errors thrown while rewriting a read-only stack', async () => {
    const failure = new Error('frozen');
    Object.defineProperty(failure, 'stack', { value: 'fixed', writable: false });
    const client = new Axios({ ...defaults, adapter: () => Promise.reject(failure) });
    await expect(client.request('/a')).rejects.toBe(failure);
    expect(failure.stack).toBe('fixed');
  });
});

describe('getUri()', () => {
  it('combines baseURL, url and params', () => {
    const { client } = createClient();
    expect(client.getUri({ baseURL: 'http://h/api', url: '/u', params: { q: 1 } })).toBe(
      'http://h/api/u?q=1'
    );
  });

  it('merges instance defaults (baseURL) into the URI', () => {
    const { client } = createClient({ baseURL: 'http://base' });
    expect(client.getUri({ url: '/p' })).toBe('http://base/p');
  });

  it('returns an absolute url unchanged when absolute URLs are allowed', () => {
    const { client } = createClient();
    expect(client.getUri({ baseURL: 'http://h/api', url: 'http://other/u' })).toBe(
      'http://other/u'
    );
  });

  it('glues an absolute url to baseURL when allowAbsoluteUrls is false', () => {
    // межовий випадок: результат — некоректна адреса "http://h/api/http://other/u"
    const { client } = createClient();
    expect(
      client.getUri({ baseURL: 'http://h/api', url: 'http://other/u', allowAbsoluteUrls: false })
    ).toBe('http://h/api/http://other/u');
  });

  it('throws ERR_INVALID_URL for a missing url without baseURL and a built-in adapter', () => {
    const client = new Axios({ ...defaults });
    expect(() => client.getUri({})).toThrow(
      expect.objectContaining({ code: AxiosError.ERR_INVALID_URL })
    );
  });

  it('returns undefined for a missing url when a custom adapter is configured', () => {
    // ХАРАКТЕРИЗАЦІЯ: підозріло — getUri() задокументовано як такий, що повертає рядок,
    // але без url і з власним адаптером повертає undefined.
    const { client } = createClient();
    expect(client.getUri({})).toBeUndefined();
  });
});

describe('method aliases', () => {
  it.each(['delete', 'get', 'head', 'options'])(
    '%s(url, config) sends the method and url',
    async (method) => {
      const { client, lastConfig } = createClient();
      await client[method]('/r', { params: { a: 1 } });
      expect(lastConfig().method).toBe(method);
      expect(lastConfig().url).toBe('/r');
      expect(lastConfig().params).toEqual({ a: 1 });
    }
  );

  it('get() forwards config.data only when it is an own property', async () => {
    const { client, lastConfig } = createClient();
    await client.get('/g', { data: { a: 1 } });
    expect(lastConfig().data).toBe('{"a":1}');
    await client.get('/g', Object.create({ data: 'inherited' }));
    expect(lastConfig().data).toBeUndefined();
  });

  it('get() works without a config argument', async () => {
    const { client, lastConfig } = createClient();
    await client.get('/g');
    expect(lastConfig().url).toBe('/g');
  });

  it.each(['post', 'put', 'patch', 'query'])('%s(url, data) sends the body', async (method) => {
    const { client, lastConfig } = createClient();
    await client[method]('/w', { a: 1 });
    expect(lastConfig().method).toBe(method);
    expect(lastConfig().data).toBe('{"a":1}');
  });

  it('postForm() sets multipart/form-data and serialises the body as FormData', async () => {
    const { client, lastConfig } = createClient();
    await client.postForm('/f', { a: '1' });
    expect(lastConfig().method).toBe('post');
    expect(lastConfig().headers.get('Content-Type')).toMatch(/^multipart\/form-data/);
    expect(lastConfig().data).not.toEqual({ a: '1' });
  });

  it('generates putForm and patchForm but no queryForm', () => {
    expect(typeof Axios.prototype.putForm).toBe('function');
    expect(typeof Axios.prototype.patchForm).toBe('function');
    expect(Axios.prototype.queryForm).toBeUndefined();
  });
});
