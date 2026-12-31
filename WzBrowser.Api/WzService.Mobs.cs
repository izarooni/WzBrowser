using System.Runtime.CompilerServices;
using MapleLib.WzLib;

namespace WzBrowser.Api;

/// <summary>A mob's stats from its info node in Mob data; anything the mob doesn't set is 0.</summary>
/// <param name="Elements">info/elemAttr as written: a letter per element (F fire, I ice, L lightning, S poison, H holy,
/// D dark, P physical) and how it takes it (1 immune, 2 resists, 3 weak), e.g. "F2I3".</param>
/// <param name="Link">The mob it borrows its animations from (info/link), if any.</param>
public record MobDto(
    int Id, string? Name, int Level, long MaxHp, long MaxMp, long Exp,
    int PhysicalAttack, int MagicAttack, int PhysicalDefense, int MagicDefense,
    int Accuracy, int Avoid, int Speed, bool Boss, bool Undead, string? Elements, int? Link);

/// <param name="File">The open file holding the mob.</param>
/// <param name="Path">Its image in that file ("0100100.img").</param>
/// <param name="Info">Its info node, or null when it has none.</param>
public record MobInfoDto(OpenedFileDto File, string Path, PropTree? Info);

public sealed partial class WzService
{
    /// <param name="Files">Its Mob files, in the order they're looked in: the first with a mob wins.</param>
    /// <param name="Names">Mob id -> String's name.</param>
    private sealed record MobLibrary(List<MobFile> Files, Dictionary<int, string> Names);

    private sealed record MobFile(string Path, Dictionary<int, MobOnDisk> Mobs);

    /// <summary>A mob as its file on disk has it, with its image's size and checksum to tell an edited copy by.</summary>
    private sealed record MobOnDisk(MobDto Stats, int Size, int Checksum)
    {
        /// <summary>An .ms pack's images have no checksum, so those are never taken to be the same.</summary>
        public bool IsSameAs(WzImage image) =>
            Checksum != 0 && Checksum == image.Checksum && Size == image.BlockSize;
    }

    /// <summary>The library's mobs as they are on disk, read once. Null until first asked for.</summary>
    private MobLibrary? _mobs;

    /// <summary>
    /// The mobs seen with unsaved edits in each open file. A save makes their images look untouched, and its checksum (a
    /// sum of the bytes) misses edits that swap two values.
    /// </summary>
    private readonly ConditionalWeakTable<Entry, HashSet<int>> _editedMobs = new();

    /// <summary>Stats read from open files' images without unsaved edits, so each is parsed for them only once.</summary>
    private readonly ConditionalWeakTable<WzImage, MobDto> _mobStats = new();

    /// <summary>Whether the library has Mob data; kept apart from the mob index, which can be let go of.</summary>
    private bool? _hasMobs;

    /// <summary>True when the library has Mob data (cheap after the first call).</summary>
    public bool HasMobs
    {
        get
        {
            if (Root == null) return false;
            lock (_mobsLock) return _hasMobs ??= (_mobImages ??= IndexMobImages()).Count > 0;
        }
    }

    /// <summary>
    /// Every mob in the library's Mob data with its stats and String's name, by id. Mob files that are open are read as
    /// they are now, with their edits.
    /// </summary>
    /// <param name="fileId">The open file whose install to read, when the server isn't pinned to a folder.</param>
    public List<MobDto> Mobs(string? fileId)
    {
        var library = Tables(fileId).ReadMobs();
        var asking = fileId == null ? null : _files.GetValueOrDefault(fileId);
        var mobs = new SortedDictionary<int, MobDto>();
        foreach (var file in library.Files)
            foreach (var mob in CurrentMobs(file, OpenMobFile(file.Path, asking), library.Names))
                mobs.TryAdd(mob.Id, mob);
        return [.. mobs.Values];
    }

    /// <summary>A mob's info node, from the given open file or else the Mob files next to it.</summary>
    public MobInfoDto MobInfo(string id, int mobId)
    {
        var location = LocateMob(id, mobId) ?? throw new KeyNotFoundException($"Mob {mobId} wasn't found.");
        var entry = Get(location.FileId);
        lock (entry.Lock)
        {
            if (Resolve(entry.File, location.Path) is not WzImage image)
                throw new KeyNotFoundException($"Mob {mobId} wasn't found.");
            // Listed, so that edits to it can be saved.
            if (!ReadOnly) entry.Hidden = false;
            var info = WithParsed(image, InfoTree);
            return new MobInfoDto(Describe(location.FileId, entry), location.Path, info);
        }

        static PropTree? InfoTree(WzImage image) => ChildTree(image, "info");
    }

    private RefLoc? LocateMob(string id, int mobId) =>
        ImageIn(id, mobId) ?? LocateNear(Get(id).Path, "mob", mobId) ?? LocateInLibrary(id, mobId);

    /// <summary>The .img at an open file's root named by a mob's or NPC's id, or null.</summary>
    private RefLoc? ImageIn(string id, int imageId)
    {
        var entry = Get(id);
        lock (entry.Lock)
            return Img(entry.File.WzDirectory, $"{imageId:D7}.img", $"{imageId}.img") is { } image
                ? new RefLoc(id, image.Name)
                : null;
    }

    /// <summary>
    /// Finds a mob in the files the mob table reads, which include .ms packs that <see cref="LocateNear"/> doesn't look
    /// in.
    /// </summary>
    private RefLoc? LocateInLibrary(string id, int mobId)
    {
        if (Tables(id).MobSource(mobId) is not { } source) return null;
        return ImageIn(Open(source, null, hidden: true).Id, mobId);
    }

    /// <summary>The library's file with a mob, or null.</summary>
    private string? MobSource(int mobId)
    {
        lock (_mobsLock)
            return (_mobImages ??= IndexMobImages()).TryGetValue(mobId, out var mob) ? mob.Source : null;
    }

    private MobLibrary ReadMobs()
    {
        if (Root == null) throw new InvalidDataException("This server isn't pinned to a folder.");
        lock (_mobsLock)
        {
            if (_mobs != null) return _mobs;
            _mobImages ??= IndexMobImages();

            var names = new Dictionary<int, string>();
            if (OpenStrings("Mob.img") is { } strings)
            {
                foreach (var mob in strings.WzProperties)
                    if (int.TryParse(mob.Name, out var id) && Text(mob["name"]) is { Length: > 0 } name)
                        names[id] = name;
                strings.WzFileParent?.Dispose();
            }

            var files = _mobImages.Values
                .Select(mob => (File: mob.Image.WzFileParent, mob.Source))
                .Distinct()
                .Select(part => ReadMobFile(part.File, part.Source, names))
                .ToList();
            return _mobs = new MobLibrary(files, names);
        }
    }

    private static MobFile ReadMobFile(WzFile file, string path, Dictionary<int, string> names)
    {
        var mobs = new Dictionary<int, MobOnDisk>();
        foreach (var (id, image) in MobImages(file))
        {
            if (mobs.ContainsKey(id)) continue;
            var stats = WithParsed(image, ReadStats);
            mobs[id] = new MobOnDisk(stats, image.BlockSize, image.Checksum);

            MobDto ReadStats(WzImage parsed) => StatsOf(id, names.GetValueOrDefault(id), parsed);
        }
        return new MobFile(path, mobs);
    }

    private static IEnumerable<(int Id, WzImage Image)> MobImages(WzFile file)
    {
        foreach (var image in file.WzDirectory.WzImages)
            if (IdOfImage(image.Name) is { } id)
                yield return (id, image);
    }

    private static MobDto StatsOf(int id, string? name, WzImage image)
    {
        var info = image["info"];
        var elements = Text(info?["elemAttr"]);
        var link = Int(info?["link"]);
        return new MobDto(
            id, name, Stat("level"), LongStat("maxHP"), LongStat("maxMP"), LongStat("exp"),
            Stat("PADamage"), Stat("MADamage"), Stat("PDDamage"), Stat("MDDamage"),
            Stat("acc"), Stat("eva"), Stat("speed"), Stat("boss") == 1, Stat("undead") == 1,
            string.IsNullOrEmpty(elements) ? null : elements,
            link == id ? null : link);

        int Stat(string stat) => Int(info?[stat]) ?? 0;
        long LongStat(string stat) => long.TryParse(Text(info?[stat]), out var number) ? number : 0;
    }

    /// <summary>
    /// The open file holding the edits to one of the library's Mob files: that file, or the saved copy of it
    /// (Mob.edited.wz) the table is asked for from. Null when neither is open.
    /// </summary>
    private Entry? OpenMobFile(string path, Entry? asking)
    {
        if (asking != null && OriginalPath(asking.Path).Equals(path, StringComparison.OrdinalIgnoreCase)) return asking;
        return _files.GetValueOrDefault(FileId(path));
    }

    /// <summary>The file a saved copy was made from by its name: Mob.wz for Mob.edited.wz, and for Mob.wz itself.</summary>
    private static string OriginalPath(string path)
    {
        var stem = System.IO.Path.GetFileName(path).Split('.')[0];
        return System.IO.Path.Combine(
            System.IO.Path.GetDirectoryName(path)!, stem + System.IO.Path.GetExtension(path));
    }

    /// <summary>
    /// A library file's mobs as they are in <paramref name="entry"/>, or on disk when it's null. Only mobs that differ
    /// from the ones on disk are read.
    /// </summary>
    private IEnumerable<MobDto> CurrentMobs(MobFile file, Entry? entry, Dictionary<int, string> names)
    {
        var onDisk = file.Mobs.Values.Select(mob => mob.Stats);
        if (entry == null) return onDisk;
        lock (entry.Lock)
        {
            if (entry.Closed) return onDisk;
            var isSameFile = file.Path.Equals(entry.SavedTo ?? entry.Path, StringComparison.OrdinalIgnoreCase);
            var edited = _editedMobs.GetOrCreateValue(entry);
            var mobs = new List<MobDto>();
            foreach (var (id, image) in MobImages(entry.File))
            {
                if (image.Changed) edited.Add(id);
                var known = edited.Contains(id) ? null : file.Mobs.GetValueOrDefault(id);
                if (known != null && (isSameFile || known.IsSameAs(image))) mobs.Add(known.Stats);
                else mobs.Add(OpenMobStats(id, names.GetValueOrDefault(id), image));
            }
            return mobs;
        }
    }

    private MobDto OpenMobStats(int id, string? name, WzImage image)
    {
        if (image.Changed) return StatsOf(id, name, image);
        return _mobStats.GetValue(image, ReadUntouched);

        MobDto ReadUntouched(WzImage untouched) => WithParsed(untouched, ReadStats);
        MobDto ReadStats(WzImage parsed) => StatsOf(id, name, parsed);
    }
}
