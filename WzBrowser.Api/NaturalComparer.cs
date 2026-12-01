namespace WzBrowser.Api;

/// <summary>
/// Orders names alphabetically, ignoring case, with runs of digits compared as numbers: 1, 2, 10, 100.img, not 1, 10, 100.img, 2.
/// Equal numbers with different padding ("02", "2") fall back to ordinal order so the result is stable.
/// </summary>
public sealed class NaturalComparer : IComparer<string>
{
    public static readonly NaturalComparer Instance = new();

    public int Compare(string? left, string? right)
    {
        if (ReferenceEquals(left, right)) return 0;
        if (left == null) return -1;
        if (right == null) return 1;

        int leftIndex = 0, rightIndex = 0;
        while (leftIndex < left.Length && rightIndex < right.Length)
        {
            if (char.IsAsciiDigit(left[leftIndex]) && char.IsAsciiDigit(right[rightIndex]))
            {
                var leftDigits = DigitRun(left, ref leftIndex);
                var rightDigits = DigitRun(right, ref rightIndex);
                var byNumber = CompareNumbers(leftDigits, rightDigits);
                if (byNumber != 0) return byNumber;
                continue;
            }
            var byLetter = char.ToUpperInvariant(left[leftIndex]).CompareTo(char.ToUpperInvariant(right[rightIndex]));
            if (byLetter != 0) return byLetter;
            leftIndex++;
            rightIndex++;
        }
        var byLength = (left.Length - leftIndex).CompareTo(right.Length - rightIndex);
        if (byLength != 0) return byLength;
        return string.CompareOrdinal(left, right);
    }

    private static ReadOnlySpan<char> DigitRun(string text, ref int index)
    {
        var start = index;
        while (index < text.Length && char.IsAsciiDigit(text[index])) index++;
        return text.AsSpan(start, index - start);
    }

    /// <summary>Compares digit strings of any length by value, without parsing them.</summary>
    private static int CompareNumbers(ReadOnlySpan<char> left, ReadOnlySpan<char> right)
    {
        left = left.TrimStart('0');
        right = right.TrimStart('0');
        if (left.Length != right.Length) return left.Length.CompareTo(right.Length);
        return left.SequenceCompareTo(right);
    }
}
