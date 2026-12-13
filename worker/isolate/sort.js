// Array.prototype.sort and Array.prototype.toSorted of node 26 (SPEC.md rule
// 13.10): a port of V8 third_party/v8/builtins/array-sort.tq as node 26 has
// it (TimSort). workerd has a newer V8 with a different merge policy, so a
// comparator that is not consistent gives another order and other calls.
// This port makes the same comparator calls in the same order as node 26.
//
// The work arrays have no prototype, so a program that puts a setter on
// Array.prototype or Object.prototype sees nothing of them. The code uses
// no method lookup on values that the program can reach.

const ArrayCtor = Array;
const ArrayPrototype = Array.prototype;
const setProto = Object.setPrototypeOf;
const apply = Reflect.apply;
const has = Reflect.has;
const nativeSort = Array.prototype.sort;
const nativeToSorted = Array.prototype.toSorted;
const ObjectCtor = Object;
const RangeErrorCtor = RangeError;
const MAX_SAFE = 9007199254740991;
const trunc = Math.trunc;

const MIN_GALLOP = 7;

// A work array: no prototype, so reads and writes of holes never reach a
// getter or setter of the program.
const work = (n) => setProto(new ArrayCtor(n), null);

// ToLength(Get(obj, "length")).
const lengthOf = (obj) => {
  const n = +obj.length; // ToNumber; throws as V8 does for a symbol or BigInt
  if (!(n > 0)) return 0; // NaN, 0, negative
  const t = trunc(n);
  return t > MAX_SAFE ? MAX_SAFE : t;
};

class State {
  constructor(cmp, items) {
    this.cmp = cmp;
    this.w = items;
    this.minGallop = MIN_GALLOP;
    this.runBase = work(0);
    this.runLength = work(0);
    this.runs = 0;
    this.temp = work(0);
  }

  compare(x, y) {
    if (this.cmp === undefined) {
      // SortCompareDefault: ToString(x), then ToString(y), then compare.
      const xs = `${x}`;
      const ys = `${y}`;
      return xs < ys ? -1 : ys < xs ? 1 : 0;
    }
    const v = +this.cmp(x, y); // SortCompareUserFn: ToNumber(Call(...)); undefined as this
    return v !== v ? 0 : v;
  }
}

// The comparator call: cmp is called with undefined as this. In a module
// (strict code) a plain call of a local function value passes undefined.
const callCmp = (cmp) => (x, y) => apply(cmp, undefined, [x, y]);

function binaryInsertionSort(st, low, startArg, high) {
  const a = st.w;
  let start = low === startArg ? startArg + 1 : startArg;
  for (; start < high; ++start) {
    let left = low;
    let right = start;
    const pivot = a[right];
    while (left < right) {
      const mid = left + ((right - left) >> 1);
      const order = st.compare(pivot, a[mid]);
      if (order < 0) right = mid;
      else left = mid + 1;
    }
    for (let p = start; p > left; --p) a[p] = a[p - 1];
    a[left] = pivot;
  }
}

function countAndMakeRun(st, lowArg, high) {
  const a = st.w;
  const low = lowArg + 1;
  if (low === high) return 1;
  let runLength = 2;
  const elementLow = a[low];
  const elementLowPred = a[low - 1];
  let order = st.compare(elementLow, elementLowPred);
  const isDescending = order < 0;
  let previous = elementLow;
  for (let idx = low + 1; idx < high; ++idx) {
    const current = a[idx];
    order = st.compare(current, previous);
    if (isDescending) {
      if (order >= 0) break;
    } else if (order < 0) {
      break;
    }
    previous = current;
    ++runLength;
  }
  if (isDescending) {
    let l = lowArg;
    let h = lowArg + runLength - 1;
    while (l < h) {
      const t = a[l];
      a[l++] = a[h];
      a[h--] = t;
    }
  }
  return runLength;
}

function copy(source, srcPos, target, dstPos, length) {
  if (srcPos < dstPos) {
    let s = srcPos + length - 1;
    let d = dstPos + length - 1;
    while (s >= srcPos) target[d--] = source[s--];
  } else {
    let s = srcPos;
    let d = dstPos;
    const to = srcPos + length;
    while (s < to) target[d++] = source[s++];
  }
}

function tempArray(st, size) {
  const min = size > 32 ? size : 32;
  if (st.temp.length >= min) return st.temp;
  st.temp = work(min);
  return st.temp;
}

function gallopLeft(st, array, key, base, length, hint) {
  let lastOfs = 0;
  let offset = 1;
  let order = st.compare(array[base + hint], key);
  if (order < 0) {
    const maxOfs = length - hint;
    while (offset < maxOfs) {
      order = st.compare(array[base + hint + offset], key);
      if (order >= 0) break;
      lastOfs = offset;
      offset = (offset << 1) + 1;
      if (offset <= 0) offset = maxOfs;
    }
    if (offset > maxOfs) offset = maxOfs;
    lastOfs = lastOfs + hint;
    offset = offset + hint;
  } else {
    const maxOfs = hint + 1;
    while (offset < maxOfs) {
      order = st.compare(array[base + hint - offset], key);
      if (order < 0) break;
      lastOfs = offset;
      offset = (offset << 1) + 1;
      if (offset <= 0) offset = maxOfs;
    }
    if (offset > maxOfs) offset = maxOfs;
    const tmp = lastOfs;
    lastOfs = hint - offset;
    offset = hint - tmp;
  }
  lastOfs++;
  while (lastOfs < offset) {
    const m = lastOfs + ((offset - lastOfs) >> 1);
    order = st.compare(array[base + m], key);
    if (order < 0) lastOfs = m + 1;
    else offset = m;
  }
  return offset;
}

function gallopRight(st, array, key, base, length, hint) {
  let lastOfs = 0;
  let offset = 1;
  let order = st.compare(key, array[base + hint]);
  if (order < 0) {
    const maxOfs = hint + 1;
    while (offset < maxOfs) {
      order = st.compare(key, array[base + hint - offset]);
      if (order >= 0) break;
      lastOfs = offset;
      offset = (offset << 1) + 1;
      if (offset <= 0) offset = maxOfs;
    }
    if (offset > maxOfs) offset = maxOfs;
    const tmp = lastOfs;
    lastOfs = hint - offset;
    offset = hint - tmp;
  } else {
    const maxOfs = length - hint;
    while (offset < maxOfs) {
      order = st.compare(key, array[base + hint + offset]);
      if (order < 0) break;
      lastOfs = offset;
      offset = (offset << 1) + 1;
      if (offset <= 0) offset = maxOfs;
    }
    if (offset > maxOfs) offset = maxOfs;
    lastOfs = lastOfs + hint;
    offset = offset + hint;
  }
  lastOfs++;
  while (lastOfs < offset) {
    const m = lastOfs + ((offset - lastOfs) >> 1);
    order = st.compare(key, array[base + m]);
    if (order < 0) offset = m;
    else lastOfs = m + 1;
  }
  return offset;
}

function mergeLow(st, baseA, lengthA, baseB, lengthB) {
  const a = st.w;
  const temp = tempArray(st, lengthA);
  copy(a, baseA, temp, 0, lengthA);
  let dest = baseA;
  let cursorTemp = 0;
  let cursorB = baseB;
  a[dest++] = a[cursorB++];
  let done = false; // false: Succeed, true: CopyB
  main: {
    if (--lengthB === 0) break main;
    if (lengthA === 1) { done = true; break main; }
    let minGallop = st.minGallop;
    for (;;) {
      let winsA = 0;
      let winsB = 0;
      for (;;) {
        const order = st.compare(a[cursorB], temp[cursorTemp]);
        if (order < 0) {
          a[dest++] = a[cursorB++];
          ++winsB;
          --lengthB;
          winsA = 0;
          if (lengthB === 0) break main;
          if (winsB >= minGallop) break;
        } else {
          a[dest++] = temp[cursorTemp++];
          ++winsA;
          --lengthA;
          winsB = 0;
          if (lengthA === 1) { done = true; break main; }
          if (winsA >= minGallop) break;
        }
      }
      ++minGallop;
      let first = true;
      while (winsA >= MIN_GALLOP || winsB >= MIN_GALLOP || first) {
        first = false;
        minGallop = minGallop - 1 > 1 ? minGallop - 1 : 1;
        st.minGallop = minGallop;
        winsA = gallopRight(st, temp, a[cursorB], cursorTemp, lengthA, 0);
        if (winsA > 0) {
          copy(temp, cursorTemp, a, dest, winsA);
          dest += winsA;
          cursorTemp += winsA;
          lengthA -= winsA;
          if (lengthA === 1) { done = true; break main; }
          if (lengthA === 0) break main;
        }
        a[dest++] = a[cursorB++];
        if (--lengthB === 0) break main;
        winsB = gallopLeft(st, a, temp[cursorTemp], cursorB, lengthB, 0);
        if (winsB > 0) {
          copy(a, cursorB, a, dest, winsB);
          dest += winsB;
          cursorB += winsB;
          lengthB -= winsB;
          if (lengthB === 0) break main;
        }
        a[dest++] = temp[cursorTemp++];
        if (--lengthA === 1) { done = true; break main; }
      }
      ++minGallop;
      st.minGallop = minGallop;
    }
  }
  if (!done) {
    if (lengthA > 0) copy(temp, cursorTemp, a, dest, lengthA);
  } else {
    copy(a, cursorB, a, dest, lengthB);
    a[dest + lengthB] = temp[cursorTemp];
  }
}

function mergeHigh(st, baseA, lengthA, baseB, lengthB) {
  const a = st.w;
  const temp = tempArray(st, lengthB);
  copy(a, baseB, temp, 0, lengthB);
  let dest = baseB + lengthB - 1;
  let cursorTemp = lengthB - 1;
  let cursorA = baseA + lengthA - 1;
  a[dest--] = a[cursorA--];
  let done = false; // false: Succeed, true: CopyA
  main: {
    if (--lengthA === 0) break main;
    if (lengthB === 1) { done = true; break main; }
    let minGallop = st.minGallop;
    for (;;) {
      let winsA = 0;
      let winsB = 0;
      for (;;) {
        const order = st.compare(temp[cursorTemp], a[cursorA]);
        if (order < 0) {
          a[dest--] = a[cursorA--];
          ++winsA;
          --lengthA;
          winsB = 0;
          if (lengthA === 0) break main;
          if (winsA >= minGallop) break;
        } else {
          a[dest--] = temp[cursorTemp--];
          ++winsB;
          --lengthB;
          winsA = 0;
          if (lengthB === 1) { done = true; break main; }
          if (winsB >= minGallop) break;
        }
      }
      ++minGallop;
      let first = true;
      while (winsA >= MIN_GALLOP || winsB >= MIN_GALLOP || first) {
        first = false;
        minGallop = minGallop - 1 > 1 ? minGallop - 1 : 1;
        st.minGallop = minGallop;
        let k = gallopRight(st, a, temp[cursorTemp], baseA, lengthA, lengthA - 1);
        winsA = lengthA - k;
        if (winsA > 0) {
          dest -= winsA;
          cursorA -= winsA;
          copy(a, cursorA + 1, a, dest + 1, winsA);
          lengthA -= winsA;
          if (lengthA === 0) break main;
        }
        a[dest--] = temp[cursorTemp--];
        if (--lengthB === 1) { done = true; break main; }
        k = gallopLeft(st, temp, a[cursorA], 0, lengthB, lengthB - 1);
        winsB = lengthB - k;
        if (winsB > 0) {
          dest -= winsB;
          cursorTemp -= winsB;
          copy(temp, cursorTemp + 1, a, dest + 1, winsB);
          lengthB -= winsB;
          if (lengthB === 1) { done = true; break main; }
          if (lengthB === 0) break main;
        }
        a[dest--] = a[cursorA--];
        if (--lengthA === 0) break main;
      }
      ++minGallop;
      st.minGallop = minGallop;
    }
  }
  if (!done) {
    if (lengthB > 0) copy(temp, 0, a, dest - (lengthB - 1), lengthB);
  } else {
    dest -= lengthA;
    cursorA -= lengthA;
    copy(a, cursorA + 1, a, dest + 1, lengthA);
    a[dest] = temp[cursorTemp];
  }
}

function mergeAt(st, i) {
  const a = st.w;
  const bases = st.runBase;
  const lengths = st.runLength;
  const size = st.runs;
  let baseA = bases[i];
  let lengthA = lengths[i];
  const baseB = bases[i + 1];
  let lengthB = lengths[i + 1];
  lengths[i] = lengthA + lengthB;
  if (i === size - 3) {
    bases[i + 1] = bases[i + 2];
    lengths[i + 1] = lengths[i + 2];
  }
  st.runs = size - 1;
  const k = gallopRight(st, a, a[baseB], baseA, lengthA, 0);
  baseA += k;
  lengthA -= k;
  if (lengthA === 0) return;
  lengthB = gallopLeft(st, a, a[baseA + lengthA - 1], baseB, lengthB, lengthB - 1);
  if (lengthB === 0) return;
  if (lengthA <= lengthB) mergeLow(st, baseA, lengthA, baseB, lengthB);
  else mergeHigh(st, baseA, lengthA, baseB, lengthB);
}

function minRunLength(nArg) {
  let n = nArg;
  let r = 0;
  while (n >= 64) {
    r |= n & 1;
    n >>= 1;
  }
  return n + r;
}

function invariant(st, n) {
  if (n < 2) return true;
  const l = st.runLength;
  return l[n - 2] > l[n - 1] + l[n];
}

function mergeCollapse(st) {
  const l = st.runLength;
  while (st.runs > 1) {
    let n = st.runs - 2;
    if (!invariant(st, n + 1) || !invariant(st, n)) {
      if (l[n - 1] < l[n + 1]) --n;
      mergeAt(st, n);
    } else if (l[n] <= l[n + 1]) {
      mergeAt(st, n);
    } else {
      break;
    }
  }
}

function mergeForceCollapse(st) {
  const l = st.runLength;
  while (st.runs > 1) {
    let n = st.runs - 2;
    if (n > 0 && l[n - 1] < l[n + 1]) --n;
    mergeAt(st, n);
  }
}

function timSort(st, length) {
  if (length < 2) return;
  let remaining = length;
  let low = 0;
  const minRun = minRunLength(remaining);
  while (remaining !== 0) {
    let run = countAndMakeRun(st, low, low + remaining);
    if (run < minRun) {
      const forced = minRun < remaining ? minRun : remaining;
      binaryInsertionSort(st, low, low + run, low + forced);
      run = forced;
    }
    st.runBase[st.runs] = low;
    st.runLength[st.runs] = run;
    st.runs++;
    mergeCollapse(st);
    low += run;
    remaining -= run;
  }
  mergeForceCollapse(st);
}

// Reads the elements: holes (sort) are left out, holes (toSorted) and
// undefined are counted. No array destructuring: it would use the iterator
// of Array.prototype, which the program can replace.
function compact(obj, len, isToSorted) {
  const items = work(0);
  let n = 0;
  let undefs = 0;
  for (let i = 0; i < len; i++) {
    if (!isToSorted && !has(obj, i)) continue;
    const element = obj[i];
    if (element === undefined) undefs++;
    else items[n++] = element;
  }
  return { items, n, undefs };
}

function checkComparator(comparefn, native, self) {
  if (comparefn !== undefined && typeof comparefn !== "function") {
    // The native method throws the TypeError of V8 before it reads anything.
    apply(native, self, [comparefn]);
  }
}

export function sort(comparefn) {
  checkComparator(comparefn, nativeSort, this);
  const obj = ObjectCtor(this === undefined || this === null ? apply(nativeSort, this, []) : this);
  const len = lengthOf(obj);
  if (len < 2) return obj;
  const c = compact(obj, len, false);
  const items = c.items;
  const n = c.n;
  const undefs = c.undefs;
  const st = new State(comparefn === undefined ? undefined : callCmp(comparefn), items);
  if (n < 8) binaryInsertionSort(st, 0, 0, n);
  else timSort(st, n);
  // Write back (strict code: a failed write throws the TypeError of V8).
  let index = 0;
  for (; index < n; index++) obj[index] = items[index];
  if (index === len) return obj;
  for (const end = n + undefs; index < end; index++) obj[index] = undefined;
  for (; index < len; index++) delete obj[index];
  return obj;
}

export function toSorted(comparefn) {
  checkComparator(comparefn, nativeToSorted, this);
  const obj = ObjectCtor(this === undefined || this === null ? apply(nativeToSorted, this, []) : this);
  const len = lengthOf(obj);
  if (len === 0) return [];
  if (len === 1) {
    const one = work(1);
    one[0] = obj[0];
    return setProto(one, ArrayPrototype);
  }
  if (len > 4294967295) throw new RangeErrorCtor("Invalid array length");
  const c = compact(obj, len, true);
  const items = c.items;
  const n = c.n;
  const st = new State(comparefn === undefined ? undefined : callCmp(comparefn), items);
  timSort(st, n);
  const result = work(len);
  for (let i = 0; i < n; i++) result[i] = items[i];
  for (let i = n; i < len; i++) result[i] = undefined;
  return setProto(result, ArrayPrototype);
}

