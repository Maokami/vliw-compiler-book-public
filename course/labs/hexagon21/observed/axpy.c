typedef unsigned u32;

/* Unsigned arithmetic is modulo 2^32. x and y must not overlap. */
void axpy(u32 *restrict y, const u32 *restrict x, u32 a, unsigned n) {
  for (unsigned i = 0; i < n; ++i)
    y[i] = a * x[i] + y[i];
}
