using System.Collections.Concurrent;
using MapleLib.WzLib;
using MapleLib.WzLib.MSFile;
using MapleLib.WzLib.Util;
using MapleLib.WzLib.WzProperties;

namespace WzBrowser.Api;

public record NodeDto(
    string Name,
    string Type,
    bool HasChildren,
    string? Value = null,
    int? Width = null,
    int? Height = null,
    string? Format = null);

/// <param name="Kind">"quest" for a quest archive (QuestInfo.img + Check.img at the root, or the modular QuestData with
/// one {id}.img per quest), "etc" for one with
/// Commodity.img at the root (Etc.wz), "canvas" for a modular install's picture file
/// (Data/Mob/_Canvas/_Canvas_000.wz), "character" for Character.wz or one of its modular parts, "item" for Item.wz or
/// one of its, "skill" for Skill.wz or one of its, "map" for Map.wz or a modular part holding maps, otherwise
/// "generic".</param>
/// <param name="Revision">Changes whenever the file's contents change (paste, delete, revert) so views know to refetch.</param>
/// <param name="Top">The classic file this one is or is part of ("Mob" for Mob.wz, Mob2.wz, Data/Mob/Mob_000.wz or
/// Packs/Mob_000.ms).</param>
/// <param name="HasMobLocations">The file's root has MobLocation.img (or MobLocations.img), unsaved edits included.</param>
public record OpenedFileDto(
    string Id,
    string Name,
    string Path,
    string Encryption,
    int Version,
    int ChildCount,
    bool Dirty,
    string? SavedTo,
    string Kind,
    long Revision,
    string Top,
    bool HasMobLocations);

public record SoundData(byte[] Bytes, string ContentType);

/// <param name="Link">Set when the sprite is a link (UOL, _inlink, _outlink): its value, shown instead of the image.</param>
/// <param name="FileId">The open file the sprite is in: the map's own, or a Map.wz part next to it.</param>
public record ObjRefResult(string FileId, string Path, NodeDto Node, string? Link);

/// <param name="Replace">When the target already holds a node of the same name, replace it instead of pasting a renamed copy.</param>
public record PasteRequest(string SourceId, string SourcePath, string? TargetPath, bool Move, bool Replace = false);
public record PasteResult(string Path, NodeDto Node, OpenedFileDto File, OpenedFileDto? SourceFile);
public record SaveResult(string Path, long Size, OpenedFileDto File);
/// <param name="Name">New name, or null to keep it.</param>
/// <param name="Value">New value in the form <see cref="NodeDto.Value"/> shows it, or null to keep it.</param>
public record NodeEditRequest(string Path, string? Name, string? Value);
/// <param name="Path">Where the property is now (differs from the request's after a rename).</param>
public record NodeEditResult(string Path, NodeDto Node, OpenedFileDto File);
/// <param name="Path">The image or property to add the new property to.</param>
/// <param name="Type">int, short, long, float, double, string, vector, uol, sub or null.</param>
/// <param name="Value">Required for the types that hold a value, in the form <see cref="NodeDto.Value"/> shows it.</param>
public record NodeCreateRequest(string Path, string Name, string Type, string? Value);

/// <param name="Name">Path relative to the library folder, e.g. "Quest/QuestData/QuestData_000.wz".</param>
/// <param name="Kind">Set when the list was narrowed to browsable files: "quest" or "etc" (see <see cref="OpenedFileDto"/>).</param>
public record LibraryFile(string Name, string Path, long Size, string? Kind = null);

/// <summary>Holds opened WZ files and resolves slash-separated paths inside them.</summary>
/// <param name="root">When set, only .wz files inside this folder can be opened or saved to (see <see cref="Library"/>).</param>
public sealed partial class WzService(string? root = null)
{
    /// <summary>The library folder this server is pinned to, or null when any file on disk may be opened.</summary>
    public string? Root { get; } = root == null ? null : System.IO.Path.TrimEndingDirectorySeparator(System.IO.Path.GetFullPath(root));
    /// <summary>Started with --read-only: files may be opened and viewed, but nothing edited, saved or closed.</summary>
    public bool ReadOnly { get; init; }
    /// <summary>
    /// How many folders deep under <see cref="Root"/> library files are looked for; null for all of them.
    /// </summary>
    public int? SearchDepth { get; init; }

    private EnumerationOptions LibrarySearch => new()
    {
        RecurseSubdirectories = true,
        MaxRecursionDepth = SearchDepth ?? int.MaxValue,
    };

    /// <summary>Each install's tables when the server isn't pinned to a folder, by install folder.</summary>
    private readonly ConcurrentDictionary<string, WzService> _installs = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// The service whose library the tables (skills, mobs, maps, ...) read: this one when it's pinned to a folder,
    /// otherwise one pinned to the install the open file <paramref name="fileId"/> is in, made once per install.
    /// That one is read only and looks for files at most two folders below the install folder.
    /// </summary>
    public WzService Tables(string? fileId)
    {
        if (Root != null) return this;
        if (fileId == null)
            throw new InvalidDataException(
                "This server isn't pinned to a folder, so the tables need an open file to read its install.");
        return _installs.GetOrAdd(InstallFolder(Get(fileId).Path), ReadInstall);
    }

    private static WzService ReadInstall(string installFolder) => new(installFolder) { ReadOnly = true, SearchDepth = 2 };

    /// <summary>
    /// The install a file is in: the modular Data folder (holding String/String.ini) or the classic folder (holding
    /// String.wz), looked for in the file's folder and at most two folders up, never searched for. Else the file's
    /// folder.
    /// </summary>
    private static string InstallFolder(string filePath)
    {
        var start = System.IO.Path.GetDirectoryName(filePath)!;
        var candidates = FolderAndParents(start, parents: 2).ToList();
        // Modular first: Data/String has a String.wz index stub that would otherwise pass for a classic install.
        return candidates.FirstOrDefault(folder => File.Exists(System.IO.Path.Combine(folder, "String", "String.ini")))
            ?? candidates.FirstOrDefault(folder => File.Exists(System.IO.Path.Combine(folder, "String.wz")))
            ?? start;
    }

    /// <summary>The folder, then up to <paramref name="parents"/> of the folders it's in.</summary>
    private static IEnumerable<string> FolderAndParents(string folder, int parents)
    {
        var current = folder;
        for (var level = 0; level <= parents && current != null; level++)
        {
            yield return current;
            current = System.IO.Path.GetDirectoryName(current);
        }
    }

    /// <summary>True when <paramref name="fullPath"/> may be read or written: always, unless the server is pinned to a folder.</summary>
    internal bool InRoot(string fullPath) =>
        Root == null || fullPath.StartsWith(Root + System.IO.Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Every .wz file under <see cref="Root"/>, by relative path. A modular folder's index stub ({name}.wz beside
    /// {name}_000.wz) is left out, since the data is in the parts.
    /// </summary>
    /// <param name="browsableOnly">Only the files with a view or table of their own (see <see cref="IsBrowsable"/>),
    /// each with its kind.</param>
    public List<LibraryFile> Library(bool browsableOnly = false)
    {
        if (Root == null) throw new InvalidDataException("This server isn't pinned to a folder.");
        if (!Directory.Exists(Root)) throw new DirectoryNotFoundException($"Library folder not found: {Root}");
        var files = WzFilesIn(Root, LibrarySearch);
        if (browsableOnly)
            files = files
                .Select(file => file with { Kind = ProbeKind(file.Path) })
                .Where(file => IsBrowsable(file.Path, file.Kind!));
        return files.OrderBy(file => file.Name, StringComparer.OrdinalIgnoreCase).ToList();
    }

    /// <summary>
    /// Every .wz file and .ms pack under <paramref name="folder"/> except a modular folder's index stub, named relative
    /// to it.
    /// </summary>
    private static IEnumerable<LibraryFile> WzFilesIn(string folder, EnumerationOptions? search = null)
    {
        search ??= new EnumerationOptions { RecurseSubdirectories = true };
        return Directory.EnumerateFiles(folder, "*.wz", search)
            .Where(path => !IsIndexStub(path))
            .Concat(Directory.EnumerateFiles(folder, "*.ms", search))
            .Select(path => new LibraryFile(RelativeName(folder, path), path, new FileInfo(path).Length));
    }

    private static string RelativeName(string folder, string path) =>
        System.IO.Path.GetRelativePath(folder, path).Replace('\\', '/');

    /// <summary>A modular file's index ({name}.wz beside {name}_000.wz) holds no data of its own.</summary>
    private static bool IsIndexStub(string path)
    {
        var folder = System.IO.Path.GetDirectoryName(path)!;
        var firstPart = System.IO.Path.GetFileNameWithoutExtension(path) + "_000" + System.IO.Path.GetExtension(path);
        return File.Exists(System.IO.Path.Combine(folder, firstPart));
    }

    /// <summary>Quest archives and Etc.wz have a view of their own; other files only have the raw tree.</summary>
    private static bool HasOwnView(string kind) => kind is "quest" or "etc";

    /// <summary>
    /// The classic files whose data the web app shows as a table of the library's data in their window (mobs, mob
    /// locations, NPCs). Keep in step with the web app's DATA_VIEWS.
    /// </summary>
    private static readonly HashSet<string> TableTops =
        new(["Mob", "Etc", "Npc"], StringComparer.OrdinalIgnoreCase);

    private static readonly char[] Digits = "0123456789".ToCharArray();

    /// <summary>The classic file a file is or is part of, without a numbered split's digits (Mob2.wz is "Mob").</summary>
    private static string TopOf(string path) => WzLayout.Classic(path, "").Top.TrimEnd(Digits);

    /// <summary>
    /// A file with something to show without the raw tree: a view of its own (quests, Commodity, the Character, Item and
    /// Skill thumbnails, or the map editor), or a library table (not for the picture-only _Canvas parts, which sit under Mob).
    /// </summary>
    public static bool IsBrowsable(string path, string kind) =>
        HasOwnView(kind) || kind is "character" or "item" or "skill" or "map"
        || kind != "canvas" && !IsCanvasFile(path) && TableTops.Contains(TopOf(path));

    /// <summary>Each file's kind, keyed by path and remembered until the file on disk changes.</summary>
    private readonly ConcurrentDictionary<string, (DateTime Written, long Size, string Kind)> _kinds = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// What kind of file this is, which takes parsing it. A browsable file stays open (hidden), since it's likely to be
    /// opened next; any other is closed again. "generic" when it can't be read.
    /// </summary>
    private string ProbeKind(string path)
    {
        var info = new FileInfo(path);
        if (_kinds.TryGetValue(path, out var known) && known.Written == info.LastWriteTimeUtc && known.Size == info.Length) return known.Kind;
        string kind;
        if (_files.TryGetValue(FileId(path), out var open)) kind = open.Kind;
        else
        {
            try
            {
                var dto = Open(path, null, hidden: true, report: false);
                kind = dto.Kind;
                if (!HasOwnView(kind)) Close(dto.Id);
            }
            catch (Exception) { kind = "generic"; }
        }
        _kinds[path] = (info.LastWriteTimeUtc, info.Length, kind);
        return kind;
    }

    private static string FileId(string fullPath) => Convert.ToHexString(System.Security.Cryptography.SHA1.HashData(
        System.Text.Encoding.UTF8.GetBytes(fullPath.ToLowerInvariant())))[..12].ToLowerInvariant();

    private static long _revisionCounter;
    private static long NextRevision() => Interlocked.Increment(ref _revisionCounter);

    private sealed class Entry(WzFile file, string path, string encryption)
    {
        /// <summary>Replaced by the newly written file after a save (see <see cref="Save"/>).</summary>
        public WzFile File { get; set; } = file;
        public string Path { get; } = path;
        public string Encryption { get; } = encryption;
        // MapleLib parses lazily and is not thread safe, so serialise access per file.
        public object Lock { get; } = new();
        /// <summary>True when the in-memory tree differs from the file on disk.</summary>
        public bool Dirty { get; set; }
        public string? SavedTo { get; set; }
        /// <summary>Its file was let go of; a request that was waiting for the lock can't read it anymore.</summary>
        public bool Closed { get; set; }
        public string Kind { get; set; } = "generic";
        /// <summary>A quest archive in the modular layout: {id}.img/QuestInfo instead of QuestInfo.img/{id}.</summary>
        public bool ModularQuests { get; set; }
        public long Revision { get; set; } = NextRevision();
        /// <summary>Lazily created name lookups (String.wz); only used by quest and etc archives.</summary>
        public NameIndex? Names { get; set; }
        /// <summary>Which quests lead into which, built the first time a chain is asked for (rebuilt after edits).</summary>
        public QuestLinks? QuestLinks { get; set; }
        /// <summary>
        /// Opened internally (e.g. Item.wz for a tooltip image) and not listed until a link actually opens it.
        /// </summary>
        public bool Hidden { get; set; }
        /// <summary>An .ms pack's layout, so a save writes its images back to the same paths with its other entries.</summary>
        public MsPackLayout? MsLayout { get; set; }
        /// <summary>Equipment id -> "Category/00000000.img", built the first time an equip is looked up.</summary>
        public Dictionary<int, string>? EquipIndex { get; set; }
        /// <summary>The edit being made (see <see cref="EditScope"/>).</summary>
        public EditScope? Edit { get; set; }
    }

    /// <summary>Records that the file's contents changed.</summary>
    private static void Touch(Entry e) { e.Dirty = true; e.Revision = NextRevision(); }

    // SaveToDisk writes a temp file relative to the process directory and uses a static string cache.
    private static readonly object SaveLock = new();

    private readonly ConcurrentDictionary<string, Entry> _files = new();

    /// <param name="hidden">Open without listing it (used for sibling files read on behalf of a quest archive).
    /// Opening a hidden file normally makes it visible.</param>
    /// <param name="browsableOnly">Refuse files without a view or table of their own (see
    /// <see cref="IsBrowsable"/>).</param>
    /// <param name="report">For a hidden open: tell the web app the file was read (<see cref="ReadLog"/>), so it opens a
    /// window for it. Off for files opened only to look at (probing a kind, searching a folder, exporting).</param>
    public OpenedFileDto Open(
        string path,
        string? encryption,
        bool hidden = false,
        bool browsableOnly = false,
        bool report = true)
    {
        path = System.IO.Path.GetFullPath(path);
        if (!InRoot(path)) throw new UnauthorizedAccessException("Only files in this server's library folder can be opened.");
        if (!File.Exists(path)) throw new FileNotFoundException("WZ file not found.", path);
        if (hidden && report) ReadLog.Record(path);
        if (browsableOnly && !IsBrowsable(path, ProbeKind(path)))
            throw new UnauthorizedAccessException(
                "Only files with a view or table of their own can be viewed from here.");

        var id = FileId(path);
        if (_files.TryGetValue(id, out var existing))
        {
            if (!hidden) ReopenListed(existing);
            return Describe(id, existing);
        }

        MsPackLayout? msLayout = null;
        var (file, version) = IsMsPack(path) ? (OpenMsPack(path, out msLayout), WzMapleVersion.BMS) : OpenWz(path, encryption);

        var root = file.WzDirectory;
        var modularQuests = IsModularQuestArchive(root);
        var entry = new Entry(file, path, version.ToString())
        {
            Kind = KindOf(path, root, modularQuests),
            ModularQuests = modularQuests,
            Hidden = hidden,
            MsLayout = msLayout,
        };
        _files[id] = entry;
        return Describe(id, entry);
    }

    /// <summary>
    /// Opening a file that's already open lists it and drops its name lookups, so the String files beside it are read
    /// again on the next lookup.
    /// </summary>
    private static void ReopenListed(Entry entry)
    {
        lock (entry.Lock)
        {
            entry.Hidden = false;
            entry.Names = null;
        }
    }

    /// <summary>Which view a file gets (see <see cref="OpenedFileDto.Kind"/>).</summary>
    private static string KindOf(string path, WzDirectory root, bool modularQuests)
    {
        var questArchive = root.GetImageByName("QuestInfo.img") != null && root.GetImageByName("Check.img") != null;
        if (modularQuests || questArchive) return "quest";
        if (root.GetImageByName(CommodityImg) != null) return "etc";
        if (IsCanvasFile(path)) return "canvas";
        if (IsCharacterFile(path)) return "character";
        if (IsItemFile(path)) return "item";
        if (IsSkillFile(path)) return "skill";
        if (IsMapFile(path, root)) return "map";
        return "generic";
    }

    /// <summary>A newer client's .ms pack (Data/Packs/Mob_00000.ms): images encrypted per entry, always BMS inside.</summary>
    internal static bool IsMsPack(string path) => path.EndsWith(".ms", StringComparison.OrdinalIgnoreCase);

    /// <summary>What a pack's WzFile doesn't hold: each image's entry path, and the entries that aren't images.</summary>
    private sealed record MsPackLayout(Dictionary<WzImage, string> EntryNames, List<KeyValuePair<string, byte[]>> NonImageEntries);

    /// <summary>
    /// Reads a whole .ms pack into memory as a WzFile with its images at the root. The key comes from the file name, so
    /// a renamed pack can't be read.
    /// </summary>
    private static WzFile OpenMsPack(string path, out MsPackLayout layout)
    {
        try
        {
            using var stream = File.OpenRead(path);
            using var ms = new WzMsFile(stream, System.IO.Path.GetFileName(path), path);
            var file = ms.LoadAsWzFile();
            layout = new MsPackLayout(new(ms.ImageEntryNames, ReferenceEqualityComparer.Instance), [.. ms.NonImageEntries]);
            return file;
        }
        catch (Exception ex) when (ex is not IOException)
        {
            throw new InvalidDataException($"Could not open MS pack ({ex.Message}).");
        }
    }

    /// <summary>Opens a .wz file, detecting its encryption when <paramref name="encryption"/> is null or "auto".</summary>
    private static (WzFile File, WzMapleVersion Version) OpenWz(string path, string? encryption)
    {
        if (WzTool.IsListFile(path))
            throw new InvalidDataException("This is a legacy list-format file (e.g. List.wz), not a standard WZ archive.");

        var auto = string.IsNullOrWhiteSpace(encryption) || encryption.Equals("auto", StringComparison.OrdinalIgnoreCase);
        short gameVersion = -1;
        var detected = auto ? WzTool.DetectMapleVersion(path, out gameVersion) : Enum.Parse<WzMapleVersion>(encryption!, ignoreCase: true);

        // MapleLib's detection can pick a wrong IV (e.g. a server using a custom one from ZLZ.dll), which shows up as
        // garbled entry names. In auto mode, check the names and fall through the other encryptions until they read sensibly.
        var candidates = new List<WzMapleVersion> { detected };
        if (auto)
        {
            if (File.Exists(System.IO.Path.Combine(System.IO.Path.GetDirectoryName(path)!, "ZLZ.dll"))) candidates.Add(WzMapleVersion.GETFROMZLZ);
            candidates.AddRange([WzMapleVersion.GMS, WzMapleVersion.EMS, WzMapleVersion.BMS, WzMapleVersion.CLASSIC]);
        }

        WzFile? file = null;
        var version = detected;
        string? lastError = null;
        foreach (var candidate in candidates.Distinct())
        {
            WzFile? attempt = null;
            try
            {
                attempt = new WzFile(path, candidate == detected ? gameVersion : (short)-1, candidate);
                var status = attempt.ParseWzFile();
                if (status != WzFileParseStatus.Success) { lastError = status.GetErrorDescription(); attempt.Dispose(); continue; }
                if (auto && !LooksDecrypted(attempt.WzDirectory)) { lastError = "Entry names are garbled."; attempt.Dispose(); continue; }
                file = attempt;
                version = candidate;
                break;
            }
            catch (Exception ex)
            {
                lastError = ex.Message;
                attempt?.Dispose();
            }
        }
        if (file == null) throw new InvalidDataException($"Could not open WZ file ({lastError}).");
        return (file, version);
    }

    // Real entry names are plain identifiers ("Cap", "01002008.img", "UIWindow.img", "Bgm00.img").
    private static readonly System.Text.RegularExpressions.Regex SaneName = new(@"^[A-Za-z0-9_.\- ']+$");

    /// <summary>
    /// With the wrong IV, names decode to junk that can still look printable (e.g. "??Z?!??"), so require them to match
    /// the identifier pattern. A few odd names are tolerated.
    /// </summary>
    private static bool LooksDecrypted(WzDirectory dir)
    {
        var names = dir.WzDirectories.Select(d => d.Name).Concat(dir.WzImages.Select(i => i.Name)).Take(30).ToList();
        return names.Count == 0 || names.Count(n => SaneName.IsMatch(n)) >= names.Count * 0.9;
    }

    /// <param name="browsableOnly">Only the files with a view or table of their own (see <see cref="IsBrowsable"/>).</param>
    public IEnumerable<OpenedFileDto> List(bool browsableOnly = false) => _files
        .Where(file => !file.Value.Hidden && (!browsableOnly || IsBrowsable(file.Value.Path, file.Value.Kind)))
        .Select(file => Describe(file.Key, file.Value));

    public bool Close(string id)
    {
        if (!_files.TryRemove(id, out var entry)) return false;
        lock (entry.Lock)
        {
            entry.Closed = true;
            ForgetHistory(entry);
            entry.File.Dispose();
        }
        return true;
    }

    /// <summary>Closes a listed file for the user, then lets go of what was only held on its behalf.</summary>
    public bool CloseAndRelease(string id)
    {
        if (!Close(id)) return false;
        ReleaseUnlisted();
        return true;
    }

    /// <summary>
    /// Lets go of every file held without being listed: those opened hidden on behalf of another (String.wz, Npc.wz,
    /// ...), the _Canvas parts that outlinks point into and the Mob files behind the mob table's sprites. Each is opened
    /// again the next time it's needed. A hidden file with unsaved changes is kept. Returns how many files were let go of.
    /// </summary>
    public int ReleaseUnlisted()
    {
        var released = 0;
        foreach (var (id, entry) in _files)
            if (entry is { Hidden: true, Dirty: false, Edit: null } && Close(id)) released++;

        foreach (var path in _canvasParts.Keys)
        {
            if (!_canvasParts.TryRemove(path, out var part) || part.File == null) continue;
            lock (part.Lock) part.File.Dispose();
            released++;
        }

        lock (_mobsLock)
        {
            var mobFiles = _mobImages?.Values.Select(mob => mob.Image.WzFileParent).OfType<WzFile>().Distinct().ToList() ?? [];
            foreach (var file in mobFiles)
            {
                file.Dispose();
                released++;
            }
            _mobImages = null;
        }

        foreach (var install in _installs.Values) released += install.ReleaseUnlisted();
        return released;
    }

    public List<NodeDto> Children(string id, string? path)
    {
        var entry = Get(id);
        lock (entry.Lock)
        {
            var node = Resolve(entry.File, path);
            var result = new List<NodeDto>();
            switch (node)
            {
                case WzFile f: AddDirectory(f.WzDirectory, result); break;
                case WzDirectory d: AddDirectory(d, result); break;
                case WzImage img:
                    if (!img.Parsed) img.ParseImage();
                    foreach (var p in img.WzProperties) result.Add(Describe(p));
                    break;
                case WzImageProperty p:
                    var target = p is WzUOLProperty ? p.GetLinkedWzImageProperty() ?? p : p;
                    if (target.WzProperties != null)
                        foreach (var c in target.WzProperties) result.Add(Describe(c));
                    break;
            }
            SortByName(result);
            return result;
        }
    }

    /// <summary>
    /// Paths of nodes whose name contains <paramref name="query"/>: every directory and .img, plus properties
    /// up to <paramref name="depth"/> levels inside each .img. A match isn't searched below; its subtree is shown whole.
    /// </summary>
    public List<string> Search(string id, string query, int depth, int limit = 500)
    {
        var results = new List<string>();
        query = query.Trim();
        if (query.Length == 0) return results;
        var entry = Get(id);
        lock (entry.Lock)
        {
            bool Hit(string name) => name.Contains(query, StringComparison.OrdinalIgnoreCase);

            void Props(IEnumerable<WzImageProperty>? props, string path, int left)
            {
                if (props == null || left <= 0) return;
                foreach (var p in props)
                {
                    if (results.Count >= limit) return;
                    var pp = path + "/" + p.Name;
                    if (Hit(p.Name)) { results.Add(pp); continue; }
                    Props((p is WzUOLProperty ? p.GetLinkedWzImageProperty() ?? p : p).WzProperties, pp, left - 1);
                }
            }

            void Dir(WzDirectory dir, string path)
            {
                foreach (var d in dir.WzDirectories)
                {
                    if (results.Count >= limit) return;
                    var dp = path.Length == 0 ? d.Name : path + "/" + d.Name;
                    if (Hit(d.Name)) results.Add(dp);
                    Dir(d, dp);
                }
                foreach (var img in dir.WzImages)
                {
                    if (results.Count >= limit) return;
                    var ip = path.Length == 0 ? img.Name : path + "/" + img.Name;
                    if (Hit(img.Name)) { results.Add(ip); continue; }
                    if (!img.Parsed) img.ParseImage();
                    Props(img.WzProperties, ip, depth);
                }
            }

            Dir(entry.File.WzDirectory, "");
        }
        return results;
    }

    public NodeDto Node(string id, string? path)
    {
        var entry = Get(id);
        lock (entry.Lock) return Describe(Resolve(entry.File, path));
    }

    public byte[] Png(string id, string path)
    {
        var entry = Get(id);
        lock (entry.Lock)
        {
            var node = Resolve(entry.File, path);
            return (node is WzImageProperty prop ? RenderCanvas(entry, prop) : null)
                ?? throw new KeyNotFoundException("Node is not an image.");
        }
    }

    /// <summary>
    /// For a placed map object (".../obj/8" or one of its children such as "l0"), the sprite it refers to at
    /// "Obj/{oS}.img/{l0}/{l1}/{l2}": in the same file when it has one, else in the Map.wz files next to it (a modular
    /// install keeps Obj in its own parts). Null when the node isn't an object.
    /// </summary>
    public ObjRefResult? ObjRef(string id, string path)
    {
        var entry = Get(id);
        string spritePath;
        lock (entry.Lock)
        {
            var node = Resolve(entry.File, path) as WzImageProperty;
            if (ObjectOf(node) is not { } obj) return null;

            var parts = new[] { "oS", "l0", "l1", "l2" }.Select(name => obj[name]?.GetString()).ToArray();
            if (parts.Any(string.IsNullOrEmpty))
                throw new KeyNotFoundException("This object is missing one of oS, l0, l1, l2.");

            spritePath = $"{parts[0]}.img/{parts[1]}/{parts[2]}/{parts[3]}";
            var ownPath = $"Obj/{spritePath}";
            if (TryResolve(entry.File, ownPath) is { } own)
                return new ObjRefResult(id, ownPath, Describe(own), LinkOf(own));
        }

        var location = InSibling(entry.Path, "Map", "Obj", FindSprite)
            ?? throw new KeyNotFoundException($"Obj/{spritePath} wasn't found in this file or the Map.wz files next to it.");
        var holder = Get(location.FileId);
        lock (holder.Lock)
        {
            var target = Resolve(holder.File, location.Path);
            return new ObjRefResult(location.FileId, location.Path, Describe(target), LinkOf(target));
        }

        string? FindSprite(Entry sibling, WzDirectory directory)
        {
            var slash = spritePath.IndexOf('/');
            if (directory.GetImageByName(spritePath[..slash]) is not { } image) return null;
            if (!image.Parsed) image.ParseImage();
            return image.GetFromPath(spritePath[(slash + 1)..]) != null ? spritePath : null;
        }
    }

    /// <summary>The placed object a node is, or is a direct child of (it has an "oS"); null otherwise.</summary>
    private static WzImageProperty? ObjectOf(WzImageProperty? node)
    {
        if (node?["oS"] != null) return node;
        if (node?.Parent is WzImageProperty parent && parent["oS"] != null) return parent;
        return null;
    }

    private static object? TryResolve(WzFile file, string path)
    {
        try { return Resolve(file, path); }
        catch (KeyNotFoundException) { return null; }
    }

    /// <summary>The link a node stands for (a UOL's value, or a canvas' _inlink/_outlink), checking frame 0 of a sub.</summary>
    private static string? LinkOf(object node)
    {
        static string? Own(WzImageProperty? p) => p switch
        {
            WzUOLProperty u => u.Value,
            WzCanvasProperty c => (c["_inlink"] ?? c["_outlink"])?.GetString(),
            _ => null,
        };
        return node is WzImageProperty prop ? Own(prop) ?? (prop is WzSubProperty ? Own(prop["0"]) : null) : null;
    }

    public SoundData Sound(string id, string path)
    {
        var entry = Get(id);
        lock (entry.Lock)
        {
            var node = Resolve(entry.File, path);
            if (node is WzImageProperty prop && prop.GetLinkedWzImageProperty() is WzBinaryProperty sound)
                return SoundOf(sound);
            throw new KeyNotFoundException("Node is not a sound.");
        }
    }

    private static SoundData SoundOf(WzBinaryProperty sound)
    {
        if (sound.IsWaveFile) return new SoundData(sound.GetBytesForWAVPlayback(), "audio/wav");
        return new SoundData(sound.GetBytes(false), "audio/mpeg");
    }

    // ---------------------------------------------------------------- helpers

    private Entry Get(string id) =>
        _files.TryGetValue(id, out var e) ? e : throw new FileNotOpenException(id);

    private static OpenedFileDto Describe(string id, Entry entry)
    {
        int count;
        bool hasMobLocations;
        lock (entry.Lock)
        {
            var root = entry.File.WzDirectory;
            count = root.WzDirectories.Count + root.WzImages.Count;
            hasMobLocations = MobLocationImage(root) != null;
        }
        return new OpenedFileDto(
            id,
            System.IO.Path.GetFileName(entry.Path),
            entry.Path,
            entry.Encryption,
            entry.File.Version,
            count,
            entry.Dirty,
            entry.SavedTo,
            entry.Kind,
            entry.Revision,
            TopOf(entry.Path),
            hasMobLocations);
    }

    // ------------------------------------------------------------ editing (in memory only)

    /// <summary>Copies (or moves) a node from one open file into a container of another (or the same) file.</summary>
    public PasteResult Paste(string targetId, PasteRequest req)
    {
        var target = Get(targetId);
        var source = Get(req.SourceId);
        var same = ReferenceEquals(target, source);

        // Lock in a fixed order so two concurrent cross-file pastes can't deadlock.
        var (first, second) = string.CompareOrdinal(targetId, req.SourceId) <= 0 ? (target, source) : (source, target);
        lock (first.Lock)
        lock (same ? new object() : second.Lock)
            return PasteLocked(targetId, target, source, req);
    }

    private PasteResult PasteLocked(string targetId, Entry target, Entry source, PasteRequest req)
    {
        var sourcePath = Normalize(req.SourcePath);
        var targetPath = Normalize(req.TargetPath);
        if (sourcePath.Length == 0) throw new InvalidDataException("A whole file can't be copied; pick a node inside it.");

        var node = Resolve(source.File, sourcePath);
        var destination = Resolve(target.File, targetPath);
        object container = destination is WzFile f ? f.WzDirectory : destination;
        using var edit = new EditScope(target).Watch(container);
        // The same file's is part of the target's.
        using var sourceEdit = new EditScope(source);
        if (req.Move) sourceEdit.Watch((node as WzObject)?.Parent);

        if (req.Move && ReferenceEquals(source, target) &&
            (targetPath == sourcePath || targetPath.StartsWith(sourcePath + "/", StringComparison.Ordinal)))
            throw new InvalidDataException("A node can't be moved into itself.");

        object added;
        switch (node)
        {
            case WzDirectory d when container is WzDirectory td:
            {
                var clone = d.DeepClone();
                clone.Name = PlaceName(d.Name, node, req.Replace, n => ChildOf(td, n));
                td.AddDirectory(clone);
                added = clone;
                break;
            }
            case WzImage i when container is WzDirectory td:
            {
                var clone = i.DeepClone();
                clone.Name = PlaceName(i.Name, node, req.Replace, n => ChildOf(td, n));
                td.AddImage(clone);
                added = clone;
                break;
            }
            case WzImageProperty p when container is IPropertyContainer pc:
            {
                var clone = p.DeepClone();
                clone.Name = PlaceName(p.Name, node, req.Replace, n => pc[n]);
                pc.AddProperty(clone);
                MarkChanged(container);
                added = clone;
                break;
            }
            default:
                throw new InvalidDataException($"A {Kind(node)} can't be pasted into a {Kind(container)}.");
        }

        var newPath = Join(targetPath, ((WzObject)added).Name);
        Touch(target);

        OpenedFileDto? sourceDto = null;
        if (req.Move)
        {
            MarkChanged(node);
            ((WzObject)node).Remove();
            Touch(source);
            if (!ReferenceEquals(source, target)) sourceDto = Describe(req.SourceId, source);
        }
        Record($"{(req.Move ? "Move" : "Paste")} {((WzObject)node).Name}", edit.Finish(), sourceEdit.Finish());

        return new PasteResult(newPath, Describe(added), Describe(targetId, target), sourceDto);
    }

    /// <summary>
    /// Renames a property and/or sets its value (numbers, strings, vectors as "x, y", UOL paths). Both are checked
    /// before either is applied, so a bad request leaves the file unchanged.
    /// </summary>
    public NodeEditResult EditNode(string id, NodeEditRequest req)
    {
        var entry = Get(id);
        lock (entry.Lock)
        {
            var path = Normalize(req.Path);
            if (Resolve(entry.File, path) is not WzImageProperty prop)
                throw new InvalidDataException("Only properties can be edited; directories and images can't.");

            var name = req.Name?.Trim();
            if (name != null && name != prop.Name)
            {
                if (name.Length == 0) throw new ArgumentException("A name is required.");
                if (name.Contains('/')) throw new ArgumentException("A name can't contain '/'.");
                // Lookups ignore case, so a sibling differing only in case would shadow one of the two.
                if (prop.Parent is IPropertyContainer pc && pc[name] is { } other && !ReferenceEquals(other, prop))
                    throw new InvalidDataException($"'{other.Name}' already exists here.");
            }
            else name = null;
            if (name == null && req.Value == null) throw new ArgumentException("Nothing to change.");

            using var edit = new EditScope(entry).Watch(prop);
            // SetValue parses before storing anything, so a bad value throws before the rename below.
            if (req.Value != null) SetValue(prop, req.Value);
            if (name != null) prop.Name = name;

            MarkChanged(prop);
            Touch(entry);
            Record(req.Value != null ? $"Set {prop.Name}" : $"Rename to {prop.Name}", edit.Finish());
            var parent = path.Contains('/') ? path[..path.LastIndexOf('/')] : "";
            return new NodeEditResult(Join(parent, prop.Name), Describe(prop), Describe(id, entry));
        }
    }

    /// <summary>
    /// Adds a new property to an image or property, or a new directory or .img to the file root or a directory. The name
    /// must be free and, for the types that hold one, the value must parse; both are checked before anything is added.
    /// </summary>
    public NodeEditResult CreateNode(string id, NodeCreateRequest req)
    {
        var entry = Get(id);
        lock (entry.Lock)
        {
            var path = Normalize(req.Path);
            var name = req.Name?.Trim() ?? "";
            if (name.Length == 0) throw new ArgumentException("A name is required.");
            if (name.Contains('/')) throw new ArgumentException("A name can't contain '/'.");
            var type = req.Type?.Trim().ToLowerInvariant() ?? "";

            var parent = Resolve(entry.File, path);
            if (parent is WzFile file) parent = file.WzDirectory;
            if (parent is WzDirectory directory) return CreateInDirectory(id, entry, path, directory, name, type);
            if (parent is not IPropertyContainer container)
                throw new InvalidDataException("Properties can only be added to an image or a property that holds others.");
            return CreateProperty(id, entry, path, container, name, type, req.Value);
        }
    }

    /// <summary>Adds an empty directory or .img (".img" is appended when missing) to the file root or a directory.</summary>
    private NodeEditResult CreateInDirectory(string id, Entry entry, string path, WzDirectory parent, string name, string type)
    {
        if (type == "image" && !name.EndsWith(".img", StringComparison.OrdinalIgnoreCase)) name += ".img";
        if (ChildOf(parent, name) is { } other) throw new InvalidDataException($"'{other.Name}' already exists here.");

        using var edit = new EditScope(entry).Watch(parent);
        WzObject added;
        switch (type)
        {
            case "directory":
                var directory = new WzDirectory(name, entry.File);
                parent.AddDirectory(directory);
                added = directory;
                break;
            case "image":
                var image = new WzImage(name) { Parsed = true, Changed = true };
                parent.AddImage(image);
                added = image;
                break;
            default:
                throw new InvalidDataException("A directory only holds directories and .img files; add properties inside an .img.");
        }
        Touch(entry);
        Record($"Add {added.Name}", edit.Finish());
        return new NodeEditResult(Join(path, added.Name), Describe(added), Describe(id, entry));
    }

    private NodeEditResult CreateProperty(string id, Entry entry, string path, IPropertyContainer parent, string name, string type, string? value)
    {
        if (parent[name] is { } other) throw new InvalidDataException($"'{other.Name}' already exists here.");

        WzImageProperty prop = type switch
        {
            "vector" => new WzVectorProperty(name, 0, 0),
            "uol" => new WzUOLProperty(name, ""),
            "sub" => new WzSubProperty(name),
            "null" => new WzNullProperty(name),
            "canvas" => NewPlaceholderCanvas(name),
            _ => NewValueProperty(name, type),
        };
        if (type is not ("sub" or "null" or "canvas"))
        {
            if (string.IsNullOrWhiteSpace(value)) throw new ArgumentException($"A {type} property needs a value.");
            SetValue(prop, value);
        }
        if (parent is WzConvexProperty && prop is not WzExtended)
            throw new InvalidDataException($"A convex property can't hold a {type}; add a vector, link or sub-property instead.");

        using var edit = new EditScope(entry).Watch(parent);
        parent.AddProperty(prop);
        MarkChanged(parent);
        Touch(entry);
        Record($"Add {prop.Name}", edit.Finish());
        return new NodeEditResult(Join(path, prop.Name), Describe(prop), Describe(id, entry));
    }

    /// <summary>A canvas holding one transparent pixel (lossless BGRA8888), there to have its picture replaced.</summary>
    private static WzCanvasProperty NewPlaceholderCanvas(string name)
    {
        var canvas = new WzCanvasProperty(name);
        ReplacePicture(canvas, new Pixels(1, 1, new byte[4]), WzPngFormat.Format2);
        return canvas;
    }

    /// <summary>Writes the current state to a NEW file. The original is never overwritten.</summary>
    public SaveResult Save(string id, string? outPath)
    {
        var entry = Get(id);
        lock (entry.Lock)
        lock (SaveLock)
        {
            if (IsMsPack(entry.Path)) return SaveMsPack(id, entry, outPath);
            string target;
            if (string.IsNullOrWhiteSpace(outPath))
            {
                var dir = System.IO.Path.GetDirectoryName(entry.Path)!;
                var stem = System.IO.Path.GetFileNameWithoutExtension(entry.Path);
                target = System.IO.Path.Combine(dir, $"{stem}.edited.wz");
                for (var n = 2; File.Exists(target); n++)
                    target = System.IO.Path.Combine(dir, $"{stem}.edited{n}.wz");
            }
            else
            {
                target = System.IO.Path.GetFullPath(outPath);
                if (!InRoot(target)) throw new UnauthorizedAccessException("Files can only be saved inside this server's library folder.");
                if (File.Exists(target)) throw new InvalidDataException($"'{target}' already exists; this app never overwrites files.");
            }

            var previous = Directory.GetCurrentDirectory();
            Directory.SetCurrentDirectory(System.IO.Path.GetDirectoryName(target)!);
            try { entry.File.SaveToDisk(target); }
            finally { Directory.SetCurrentDirectory(previous); }

            // SaveToDisk unparses every image afterwards, and the edited ones can't be read back from the original,
            // so they'd show up empty (and a second save would write them empty). Carry on from the file just written.
            var saved = new WzFile(target, entry.File.Version, entry.File.MapleVersion);
            var status = saved.ParseWzFile();
            if (status != WzFileParseStatus.Success)
            {
                saved.Dispose();
                throw new InvalidDataException($"Saved to '{target}', but it couldn't be read back ({status.GetErrorDescription()}). Reopen the file before editing further.");
            }
            entry.File.Dispose();
            entry.File = saved;
            ForgetHistory(entry);
            entry.Revision = NextRevision();

            entry.Dirty = false;
            entry.SavedTo = target;
            return new SaveResult(target, new FileInfo(target).Length, Describe(id, entry));
        }
    }

    /// <summary>
    /// Writes an .ms pack to a NEW file. Its key is derived from the file name, so a renamed copy couldn't be put back in
    /// place; by default the copy keeps the original name in an "edited" folder beside it (edited2, ... when taken).
    /// </summary>
    private SaveResult SaveMsPack(string id, Entry entry, string? outPath)
    {
        var name = System.IO.Path.GetFileName(entry.Path);
        string target;
        if (string.IsNullOrWhiteSpace(outPath))
        {
            var dir = System.IO.Path.GetDirectoryName(entry.Path)!;
            target = System.IO.Path.Combine(dir, "edited", name);
            for (var n = 2; File.Exists(target); n++)
                target = System.IO.Path.Combine(dir, $"edited{n}", name);
        }
        else
        {
            target = System.IO.Path.GetFullPath(outPath);
            if (!IsMsPack(target)) throw new InvalidDataException("An .ms pack can only be saved as another .ms file.");
            if (!InRoot(target)) throw new UnauthorizedAccessException("Files can only be saved inside this server's library folder.");
            if (File.Exists(target)) throw new InvalidDataException($"'{target}' already exists; this app never overwrites files.");
        }
        Directory.CreateDirectory(System.IO.Path.GetDirectoryName(target)!);

        using (var output = new FileStream(target, FileMode.CreateNew, FileAccess.ReadWrite))
        using (var pack = new WzMsFile(output, System.IO.Path.GetFileName(target), target, leaveOpen: true, isSavingFile: true))
            pack.Save(entry.File, entry.MsLayout?.EntryNames, entry.MsLayout?.NonImageEntries);

        // Read it back, so a pack that can't be decrypted is caught now and later edits build on what was written.
        WzFile saved;
        MsPackLayout savedLayout;
        try { saved = OpenMsPack(target, out savedLayout); }
        catch (InvalidDataException ex)
        {
            throw new InvalidDataException($"Saved to '{target}', but it couldn't be read back ({ex.Message}). Reopen the file before editing further.");
        }
        entry.File.Dispose();
        entry.File = saved;
        ForgetHistory(entry);
        entry.MsLayout = savedLayout;
        entry.Revision = NextRevision();
        entry.Dirty = false;
        entry.SavedTo = target;
        return new SaveResult(target, new FileInfo(target).Length, Describe(id, entry));
    }

    /// <summary>Discards in-memory edits by reloading the file from disk.</summary>
    public OpenedFileDto Revert(string id)
    {
        var entry = Get(id);
        var (path, encryption) = (entry.Path, entry.Encryption);
        Close(id);
        return Open(path, encryption);
    }

    private static string Normalize(string? path) => string.Join('/', (path ?? "").Split('/', StringSplitOptions.RemoveEmptyEntries));
    private static string Join(string parent, string name) => parent.Length == 0 ? name : $"{parent}/{name}";

    private static string Kind(object node) => node switch
    {
        WzDirectory => "directory",
        WzImage => "image",
        WzImageProperty p => p.PropertyType.ToString().ToLowerInvariant() + " property",
        _ => node.GetType().Name,
    };

    /// <summary>
    /// MapleLib only re-serialises images flagged as changed, and nested edits don't flag the image. One flagged before
    /// it's parsed is never read from the file and counts as empty, so it's parsed first.
    /// </summary>
    private static void MarkChanged(object node)
    {
        switch (node)
        {
            case WzImage image:
                image.ParseImage();
                image.Changed = true;
                break;
            case WzImageProperty p: if (p.ParentImage is { } img) img.Changed = true; break;
        }
    }

    private static WzObject? ChildOf(WzDirectory directory, string name)
    {
        WzObject? child = directory.GetDirectoryByName(name);
        return child ?? directory.GetImageByName(name);
    }

    /// <summary>
    /// The name a pasted node takes. With <paramref name="replace"/>, a different node already called that is removed
    /// so the paste takes its place; otherwise the paste gets a free "_copy" name.
    /// </summary>
    private static string PlaceName(string name, object pasted, bool replace, Func<string, WzObject?> existing)
    {
        if (replace && existing(name) is { } taken && !ReferenceEquals(taken, pasted))
        {
            MarkChanged(taken);
            taken.Remove();
            return name;
        }
        return UniqueName(name, n => existing(n) != null);
    }

    private static string UniqueName(string name, Func<string, bool> exists)
    {
        if (!exists(name)) return name;
        var ext = name.EndsWith(".img", StringComparison.OrdinalIgnoreCase) ? ".img" : "";
        var stem = name[..^ext.Length];
        for (var n = 1; ; n++)
        {
            var candidate = n == 1 ? $"{stem}_copy{ext}" : $"{stem}_copy{n}{ext}";
            if (!exists(candidate)) return candidate;
        }
    }

    private static object Resolve(WzFile file, string? path)
    {
        object current = file;
        if (string.IsNullOrEmpty(path)) return current;

        foreach (var segment in path.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            current = current switch
            {
                WzFile f => (object?)f.WzDirectory.GetDirectoryByName(segment) ?? f.WzDirectory.GetImageByName(segment),
                WzDirectory d => (object?)d.GetDirectoryByName(segment) ?? d.GetImageByName(segment),
                WzImage img => img[segment],
                WzImageProperty p => (p is WzUOLProperty ? p.GetLinkedWzImageProperty() ?? p : p)[segment],
                _ => null,
            } ?? throw new KeyNotFoundException($"'{segment}' not found in path '{path}'.");
        }
        return current;
    }

    /// <summary>Folders stay above images; within each, names go in natural order (see <see cref="NaturalComparer"/>).</summary>
    private static void SortByName(List<NodeDto> nodes)
    {
        nodes.Sort((left, right) =>
        {
            var byFolder = IsFolder(right).CompareTo(IsFolder(left));
            if (byFolder != 0) return byFolder;
            return NaturalComparer.Instance.Compare(left.Name, right.Name);
        });
    }

    private static bool IsFolder(NodeDto node) => node.Type == "directory";

    private static void AddDirectory(WzDirectory dir, List<NodeDto> into)
    {
        foreach (var d in dir.WzDirectories) into.Add(Describe(d));
        foreach (var i in dir.WzImages) into.Add(Describe(i));
    }

    private static NodeDto Describe(object node) => node switch
    {
        WzFile f => new NodeDto(f.Name, "file", true),
        WzDirectory d => new NodeDto(d.Name, "directory", d.WzDirectories.Count + d.WzImages.Count > 0),
        // Images are parsed lazily, so assume they can be expanded.
        WzImage i => new NodeDto(i.Name, "image", true),
        WzCanvasProperty c => new NodeDto(c.Name, "canvas", c.WzProperties?.Count > 0,
            Width: c.PngProperty?.Width, Height: c.PngProperty?.Height,
            Value: c.PngProperty is { } png ? $"{png.Width}x{png.Height}" : null,
            Format: c.PngProperty is { } fmt ? FormatKey(fmt.Format) : null),
        WzVectorProperty v => new NodeDto(v.Name, "vector", false, $"{v.X.Value}, {v.Y.Value}"),
        WzBinaryProperty s => new NodeDto(s.Name, "sound", false, $"{s.Length} ms"),
        WzUOLProperty u => new NodeDto(u.Name, "uol", false, u.Value),
        WzSubProperty sp => new NodeDto(sp.Name, "sub", sp.WzProperties.Count > 0),
        WzConvexProperty cv => new NodeDto(cv.Name, "convex", cv.WzProperties.Count > 0),
        WzStringProperty s => new NodeDto(s.Name, "string", false, s.Value),
        WzIntProperty n => new NodeDto(n.Name, "int", false, n.Value.ToString()),
        WzShortProperty n => new NodeDto(n.Name, "short", false, n.Value.ToString()),
        WzLongProperty n => new NodeDto(n.Name, "long", false, n.Value.ToString()),
        WzFloatProperty n => new NodeDto(n.Name, "float", false, n.Value.ToString(System.Globalization.CultureInfo.InvariantCulture)),
        WzDoubleProperty n => new NodeDto(n.Name, "double", false, n.Value.ToString(System.Globalization.CultureInfo.InvariantCulture)),
        WzNullProperty n => new NodeDto(n.Name, "null", false),
        WzImageProperty p => new NodeDto(p.Name, p.PropertyType.ToString().ToLowerInvariant(), p.WzProperties?.Count > 0),
        _ => new NodeDto(node.ToString() ?? "?", "unknown", false),
    };
}
