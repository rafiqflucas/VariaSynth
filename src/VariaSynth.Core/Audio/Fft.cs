namespace VariaSynth.Core.Audio;

/// <summary>In-place iterative radix-2 complex FFT.</summary>
public static class Fft
{
    public static void Forward(Span<double> re, Span<double> im) => Transform(re, im, inverse: false);

    /// <summary>Inverse transform, scaled by 1/N so that Inverse(Forward(x)) == x.</summary>
    public static void Inverse(Span<double> re, Span<double> im)
    {
        Transform(re, im, inverse: true);
        double scale = 1.0 / re.Length;
        for (int i = 0; i < re.Length; i++)
        {
            re[i] *= scale;
            im[i] *= scale;
        }
    }

    public static int NextPowerOfTwo(int value)
    {
        int n = 1;
        while (n < value)
        {
            n <<= 1;
        }

        return n;
    }

    private static void Transform(Span<double> re, Span<double> im, bool inverse)
    {
        int n = re.Length;
        if (n != im.Length || (n & (n - 1)) != 0)
        {
            throw new ArgumentException("FFT length must be a power of two and both spans must match.");
        }

        for (int i = 1, j = 0; i < n; i++)
        {
            int bit = n >> 1;
            for (; (j & bit) != 0; bit >>= 1)
            {
                j ^= bit;
            }

            j ^= bit;
            if (i < j)
            {
                (re[i], re[j]) = (re[j], re[i]);
                (im[i], im[j]) = (im[j], im[i]);
            }
        }

        for (int len = 2; len <= n; len <<= 1)
        {
            double angle = 2 * Math.PI / len * (inverse ? 1 : -1);
            double wRe = Math.Cos(angle), wIm = Math.Sin(angle);
            int half = len >> 1;
            for (int start = 0; start < n; start += len)
            {
                double cRe = 1, cIm = 0;
                for (int k = 0; k < half; k++)
                {
                    int a = start + k, b = a + half;
                    double xRe = re[b] * cRe - im[b] * cIm;
                    double xIm = re[b] * cIm + im[b] * cRe;
                    re[b] = re[a] - xRe;
                    im[b] = im[a] - xIm;
                    re[a] += xRe;
                    im[a] += xIm;
                    double next = cRe * wRe - cIm * wIm;
                    cIm = cRe * wIm + cIm * wRe;
                    cRe = next;
                }
            }
        }
    }
}
