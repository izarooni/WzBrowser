using MapleLib.WzLib;
using MapleLib.WzLib.WzProperties;

namespace WzBrowser.Api;

/// <param name="Archive">The quest archive holding the quest, by its library name (see <see cref="LibraryFile.Name"/>).</param>
/// <param name="Starts">The NPC hands the quest out (Check/0/npc).</param>
/// <param name="Ends">The NPC completes it (Check/1/npc).</param>
public record NpcQuestDto(int Id, string Name, string Archive, bool Starts, bool Ends);

/// <param name="Path">Where the value is: below the NPC's String entry ("n0") or its .img ("info/trunkPut").</param>
public record NpcPropertyDto(string Path, string Value);

/// <param name="Func">What String says it does ("Storage Keeper").</param>
/// <param name="Known">The library's Npc data has the NPC; a quest can name one it doesn't.</param>
/// <param name="Texts">Everything String has for it: name, func and what it says (n0, n1, d0, ...).</param>
/// <param name="Properties">The values in its .img, without pictures and what's below them.</param>
public record NpcDto(
    int Id, string? Name, string? Func, bool Known,
    List<NpcPropertyDto> Texts, List<NpcPropertyDto> Properties, List<NpcQuestDto> Quests);

/// <param name="Archives">Each quest archive's path, by the name <see cref="NpcQuestDto.Archive"/> gives it.</param>
public record NpcsDto(List<NpcDto> Npcs, Dictionary<string, string> Archives);

public sealed partial class WzService
{
    /// <summary>The library's NPCs as its Npc and String files on disk have them.</summary>
    /// <param name="Stamp">Those files' paths, write times and sizes when they were read.</param>
    private sealed record NpcLibrary(
        string Stamp, Dictionary<int, NpcOnDisk> Npcs, Dictionary<int, List<NpcPropertyDto>> Texts);

    /// <param name="Source">The file holding the NPC.</param>
    private sealed record NpcOnDisk(string Source, List<NpcPropertyDto> Properties);

    /// <summary>Null until first asked for; read again when the files on disk change.</summary>
    private NpcLibrary? _npcLibrary;
    private readonly object _npcLibraryLock = new();

    /// <summary>The library's NPCs, with the open quest archives' revisions and the NPC files they were built from.</summary>
    private (string Key, NpcLibrary Library, NpcsDto Npcs)? _npcs;
    /// <summary>The library's first quest archive, whose neighbours hold the NPCs; "" once looked for and not found.</summary>
    private string? _firstQuestArchive;
    private bool? _hasNpcs;
    private readonly object _npcsLock = new();

    /// <summary>True when the library has Npc data (cheap after the first call).</summary>
    public bool HasNpcs
    {
        get
        {
            if (Root == null) return false;
            try { return _hasNpcs ??= NpcFiles().Any(); }
            catch (DirectoryNotFoundException) { return false; } // looked for again once the folder exists
        }
    }

    /// <summary>
    /// Every NPC in the library's Npc data, and any other its quests name, by id: String's texts, its own values and the
    /// quests that start or end at it (Check/0/npc, Check/1/npc). Rebuilt when a quest archive's contents or the Npc and
    /// String files on disk change.
    /// </summary>
    public NpcsDto Npcs()
    {
        if (Root == null) throw new InvalidDataException("This server isn't pinned to a folder.");
        var library = ReadNpcLibrary();
        lock (_npcsLock)
        {
            var archives = QuestArchives()
                .Select(file => (file.Name, file.Path, Entry: Get(Open(file.Path, null, hidden: true).Id)))
                .ToList();
            var key = string.Join("|", archives.Select(archive => $"{archive.Name}:{archive.Entry.Revision}"));
            if (_npcs is { } cached && cached.Key == key && cached.Library == library) return cached.Npcs;

            var questsByNpc = QuestsByNpc(archives.Select(archive => (archive.Name, archive.Entry)));
            var npcs = library.Npcs.Keys
                .Union(questsByNpc.Keys)
                .Order()
                .Select(id => ToNpc(id, library, questsByNpc.GetValueOrDefault(id) ?? []))
                .ToList();
            var result = new NpcsDto(npcs, archives.ToDictionary(archive => archive.Name, archive => archive.Path));
            _npcs = (key, library, result);
            return result;
        }
    }

    private static NpcDto ToNpc(int id, NpcLibrary library, List<NpcQuestDto> quests)
    {
        var texts = library.Texts.GetValueOrDefault(id) ?? [];
        var npc = library.Npcs.GetValueOrDefault(id);
        return new NpcDto(id, TextAt("name"), TextAt("func"), npc != null, texts, npc?.Properties ?? [], quests);

        string? TextAt(string path) => texts.Find(text => text.Path == path)?.Value;
    }

    /// <summary>The quests that start or end at each NPC, by quest id.</summary>
    private static Dictionary<int, List<NpcQuestDto>> QuestsByNpc(IEnumerable<(string Name, Entry Entry)> archives)
    {
        var byNpc = new Dictionary<int, Dictionary<(string Archive, int Quest), NpcQuestDto>>();
        foreach (var (archive, entry) in archives)
            lock (entry.Lock)
                foreach (var (quest, check) in QuestChecks(entry))
                {
                    var name = QuestName(entry, quest);
                    if (IntOf(check["0"]?["npc"]) is { } start) Add(start, archive, quest, name, starts: true);
                    if (IntOf(check["1"]?["npc"]) is { } end) Add(end, archive, quest, name, starts: false);
                }
        return byNpc.ToDictionary(npc => npc.Key, npc => npc.Value.Values.OrderBy(quest => quest.Id).ToList());

        void Add(int npc, string archive, int quest, string name, bool starts)
        {
            if (!byNpc.TryGetValue(npc, out var quests)) byNpc[npc] = quests = [];
            var known = quests.GetValueOrDefault((archive, quest))
                ?? new NpcQuestDto(quest, name, archive, false, false);
            quests[(archive, quest)] = starts ? known with { Starts = true } : known with { Ends = true };
        }
    }

    /// <summary>The library's Npc files and packs, in the order they're looked in: the first with an NPC wins.</summary>
    private IEnumerable<string> NpcFiles() => LibraryParts("Npc", ".wz").Concat(LibraryParts("Npc", ".ms"));

    private NpcLibrary ReadNpcLibrary()
    {
        lock (_npcLibraryLock)
        {
            var stamp = string.Join("|", NpcFiles().Concat(LibraryParts("String", ".wz")).Select(NameIndex.StampOf));
            if (_npcLibrary?.Stamp == stamp) return _npcLibrary;

            var npcs = new Dictionary<int, NpcOnDisk>();
            foreach (var (file, source, _) in OpenSources("Npc"))
                using (file)
                    foreach (var image in file.WzDirectory.WzImages)
                        if (IdOfImage(image.Name) is { } id && !npcs.ContainsKey(id))
                            npcs[id] = new NpcOnDisk(source, WithParsed(image, parsed => ValuesIn(parsed.WzProperties)));
            return _npcLibrary = new NpcLibrary(stamp, npcs, ReadNpcTexts());
        }
    }

    private Dictionary<int, List<NpcPropertyDto>> ReadNpcTexts()
    {
        var texts = new Dictionary<int, List<NpcPropertyDto>>();
        if (OpenStrings("Npc.img") is not { } strings) return texts;
        foreach (var npc in strings.WzProperties)
            if (int.TryParse(npc.Name, out var id))
                texts[id] = ValuesIn(npc.WzProperties);
        strings.WzFileParent?.Dispose();
        return texts;
    }

    /// <summary>Every value at or below the nodes, but for pictures (and what's below them), links, positions and sounds.</summary>
    private static List<NpcPropertyDto> ValuesIn(IEnumerable<WzImageProperty>? nodes)
    {
        var values = new List<NpcPropertyDto>();
        AddValues(nodes, "");
        return values;

        void AddValues(IEnumerable<WzImageProperty>? level, string path)
        {
            foreach (var node in level ?? [])
            {
                if (node is WzCanvasProperty or WzUOLProperty or WzVectorProperty or WzConvexProperty or WzBinaryProperty)
                    continue;
                var nodePath = Join(path, node.Name);
                if (node.WzProperties is { Count: > 0 } children) AddValues(children, nodePath);
                else values.Add(new NpcPropertyDto(nodePath, Describe(node).Value ?? ""));
            }
        }
    }

    /// <summary>
    /// Finds an NPC's .img in the given open file, or else in the library's Npc files, which is then opened and listed.
    /// </summary>
    public RefOpenResult OpenNpc(string id, int npcId)
    {
        var location = ImageIn(id, npcId);
        if (location == null && Tables(id).NpcSource(npcId) is { } source)
            location = ImageIn(Open(source, null, hidden: true).Id, npcId);
        if (location == null) throw new KeyNotFoundException($"NPC {npcId} wasn't found.");
        var entry = Get(location.FileId);
        entry.Hidden = false;
        return new RefOpenResult(Describe(location.FileId, entry), location.Path);
    }

    /// <summary>The library's file with an NPC, or null.</summary>
    private string? NpcSource(int npcId) => ReadNpcLibrary().Npcs.GetValueOrDefault(npcId)?.Source;

    /// <summary>The NPC's standing sprite, following info/link to the NPC it borrows its look from.</summary>
    public byte[]? NpcSprite(int id)
    {
        if (MapAnchor() is not { } anchor) return null;
        for (var hops = 0; hops < 4; hops++)
        {
            var loc = LocateNear(anchor, "npc", id);
            if (loc == null) return null;
            if (Preview(loc, "npc") is { } png) return png;
            var entry = Get(loc.FileId);
            int? link;
            lock (entry.Lock) link = Resolve(entry.File, loc.Path) is WzImage img ? Int(img["info"]?["link"]) : null;
            if (link is not { } next || next == id) return null;
            id = next;
        }
        return null;
    }

    /// <summary>Each quest's Check section: Check.img/{id} in a classic archive, {id}.img/Check in a modular one.</summary>
    private static IEnumerable<(int Quest, WzImageProperty Check)> QuestChecks(Entry entry)
    {
        if (entry.ModularQuests)
        {
            foreach (var img in entry.File.WzDirectory.WzImages)
                if (ModularQuestId(img.Name) is { } qid && img["Check"] is { } check)
                    yield return (qid, check);
        }
        else
        {
            foreach (var p in entry.File.WzDirectory.GetImageByName("Check.img")?.WzProperties ?? Enumerable.Empty<WzImageProperty>())
                if (int.TryParse(p.Name, out var qid))
                    yield return (qid, p);
        }
    }

    private string? FirstQuestArchive()
    {
        lock (_npcsLock)
        {
            if (_firstQuestArchive == null)
            {
                try { _firstQuestArchive = QuestArchives().FirstOrDefault()?.Path ?? ""; }
                catch (DirectoryNotFoundException) { return null; } // looked for again once the folder exists
            }
            return _firstQuestArchive is { Length: > 0 } s ? s : null;
        }
    }

    private IEnumerable<LibraryFile> QuestArchives() => Library(browsableOnly: true).Where(f => f.Kind == "quest");
}
