using System.Xml;
using MapleLib.WzLib;
using MapleLib.WzLib.Serializer;
using MapleLib.WzLib.WzProperties;

namespace WzBrowser.Api;

/// <param name="Imported">The nodes put in; 0 when the import stopped at <paramref name="Conflicts"/>.</param>
/// <param name="Conflicts">Paths (from the import target) the target already holds. When the request said
/// <see cref="NameClash.Ask"/>, nothing was imported or changed.</param>
public record XmlImportResult(string Path, OpenedFileDto File, int Imported, List<string> Conflicts);

/// <summary>What to do with an imported node whose name the target already holds.</summary>
public enum NameClash
{
    /// <summary>Import nothing and report the names, so the user can choose.</summary>
    Ask,
    /// <summary>Remove the node already there.</summary>
    Replace,
    /// <summary>Keep the node already there and give the imported one a free "_copy" name.</summary>
    KeepBoth,
}

/// <summary>A node of XML about to be imported, by name only, for <see cref="WzService.NewXmlPaths"/>.</summary>
public record XmlNameTree(string Name, List<XmlNameTree>? Children);

public sealed partial class WzService
{
    /// <summary>
    /// The paths (from the target) of the nodes in <paramref name="nodes"/> the target doesn't hold, at any depth. Only
    /// the topmost of each is listed: everything under a new node is new too. A node the target holds is looked into.
    /// </summary>
    public List<string> NewXmlPaths(string id, string? path, IReadOnlyList<XmlNameTree> nodes)
    {
        var entry = Get(id);
        lock (entry.Lock)
        {
            var target = Resolve(entry.File, Normalize(path));
            object container = target is WzFile file ? file.WzDirectory : target;
            var result = new List<string>();
            CollectNewPaths(container, nodes, "", result);
            return result;
        }
    }

    private static void CollectNewPaths(object container, IEnumerable<XmlNameTree> nodes, string prefix, List<string> result)
    {
        foreach (var node in nodes)
        {
            var nodePath = prefix + node.Name;
            var there = ChildNamed(container, node.Name);
            if (there == null)
                result.Add(nodePath);
            else if (node.Children is { Count: > 0 })
                CollectNewPaths(there, node.Children, nodePath + "/", result);
        }
    }

    /// <summary>The child an import would meet under <paramref name="container"/>, as <see cref="ExistingIn"/> finds it.</summary>
    private static WzObject? ChildNamed(object container, string name)
    {
        switch (container)
        {
            case WzDirectory directory:
                return ChildOf(directory, name);
            case WzImage image:
                if (!image.Parsed) image.ParseImage();
                return image[name];
            case IPropertyContainer properties:
                return properties[name];
            default:
                return null;
        }
    }

    /// <summary>
    /// Puts server XML (.img.xml, the classic layout <see cref="ExportImageXml"/> writes, or an xmldump) into a node.
    /// Into the file or a folder, each XML becomes an .img (an xmldump's folders become folders); into an .img or a
    /// property, each XML's top-level properties are added to it. Every file is read before anything changes, so a bad
    /// one, or names already taken when <paramref name="clash"/> is <see cref="NameClash.Ask"/>, leave the file as it was.
    /// Canvas pictures (basedata) are stored as lossless BGRA8888.
    /// </summary>
    /// <param name="select">
    /// Which nodes to import, as paths from the target ("SkillEx", "SkillEx/main/backgrnd"); null or empty imports
    /// everything. A selected node comes with everything under it. Its ancestors that the target already holds are
    /// added to rather than replaced; ones it doesn't hold are added with only their selected descendants.
    /// </param>
    public XmlImportResult ImportXml(string id, string? path, IReadOnlyList<(string Name, Stream Xml)> files, NameClash clash,
        IReadOnlyCollection<string>? select = null)
    {
        if (files.Count == 0) throw new ArgumentException("No XML files were uploaded.");
        var entry = Get(id);
        lock (entry.Lock)
        {
            path = Normalize(path);
            var target = Resolve(entry.File, path);
            object container = target is WzFile f ? f.WzDirectory : target;
            if (container is not (WzDirectory or IPropertyContainer))
                throw new InvalidDataException($"XML can't be imported into a {Kind(target)}.");
            if (container is WzImage image && !image.Parsed) image.ParseImage();

            var pictures = new Dictionary<WzCanvasProperty, string>(ReferenceEqualityComparer.Instance);
            var nodes = new List<WzObject>();
            foreach (var (name, xml) in files)
                nodes.AddRange(ReadXmlNodes(name, xml, entry.File, container, pictures));
            var twice = nodes.GroupBy(n => n.Name).FirstOrDefault(g => g.Count() > 1);
            if (twice != null) throw new InvalidDataException($"“{twice.Key}” is in more than one of the imported files.");

            var selection = select is { Count: > 0 } ? new XmlSelection(select) : null;
            var plan = new List<(object Into, WzObject Node)>();
            var conflicts = new List<string>();
            PlanImport(container, nodes, "", selection, plan, conflicts);
            selection?.ThrowIfUnmatched();
            if (plan.Count == 0) throw new InvalidDataException("Nothing was selected to import.");
            if (conflicts.Count > 0 && clash == NameClash.Ask) return new XmlImportResult(path, Describe(id, entry), 0, conflicts);

            // Decoded before anything changes, so a broken picture leaves the file as it was.
            foreach (var (_, node) in plan) StorePictures(node, pictures);

            using var edit = new EditScope(entry);
            foreach (var (into, node) in plan)
            {
                edit.Watch(into);
                node.Name = PlaceName(node.Name, node, clash == NameClash.Replace, ExistingIn(into));
                AddImported(into, node);
            }
            Touch(entry);
            var intoName = target is WzObject o ? o.Name : System.IO.Path.GetFileName(entry.Path);
            Record($"Import XML into {intoName}", edit.Finish());
            return new XmlImportResult(path, Describe(id, entry), plan.Count, conflicts);
        }
    }

    /// <summary>The selected paths of an import: a path picks the node and everything under it.</summary>
    private sealed class XmlSelection(IEnumerable<string> paths)
    {
        private readonly HashSet<string> _picked = paths.Select(p => p.Trim('/')).Where(p => p.Length > 0).ToHashSet(StringComparer.Ordinal);
        private readonly HashSet<string> _found = new(StringComparer.Ordinal);

        public bool Picked(string path)
        {
            if (!_picked.Contains(path)) return false;
            _found.Add(path);
            return true;
        }

        /// <summary>Something under <paramref name="path"/> is picked, but not the node itself.</summary>
        public bool Under(string path) => _picked.Any(p => p.StartsWith(path + "/", StringComparison.Ordinal));

        /// <summary>A picked path that isn't in the XML (and isn't under another picked node) is a mistake, not a no-op.</summary>
        public void ThrowIfUnmatched()
        {
            var missing = _picked.FirstOrDefault(p => !_found.Contains(p) && !_found.Any(f => p.StartsWith(f + "/", StringComparison.Ordinal)));
            if (missing != null) throw new InvalidDataException($"“{missing}” isn't in the XML.");
        }
    }

    /// <summary>
    /// Decides where each imported node goes. A picked node goes into <paramref name="into"/> (a conflict when the name
    /// is taken); a node with only descendants picked is entered when the target holds a node like it there, and
    /// otherwise trimmed to its picked descendants and added whole.
    /// </summary>
    private static void PlanImport(object into, IEnumerable<WzObject> nodes, string prefix, XmlSelection? selection,
        List<(object Into, WzObject Node)> plan, List<string> conflicts)
    {
        var existing = ExistingIn(into);
        foreach (var node in nodes.ToList())
        {
            var nodePath = prefix + node.Name;
            if (selection == null || selection.Picked(nodePath))
            {
                if (existing(node.Name) != null) conflicts.Add(nodePath);
                plan.Add((into, node));
            }
            else if (selection.Under(nodePath))
            {
                var there = existing(node.Name);
                if (there != null && SameKindOfContainer(there, node))
                {
                    if (there is WzImage image && !image.Parsed) image.ParseImage();
                    PlanImport(there, XmlChildren(node), nodePath + "/", selection, plan, conflicts);
                    continue;
                }
                Trim(node, nodePath + "/", selection);
                if (there != null) conflicts.Add(nodePath);
                plan.Add((into, node));
            }
        }
    }

    private static bool SameKindOfContainer(WzObject there, WzObject node) => (there, node) switch
    {
        (WzDirectory, WzDirectory) => true,
        (WzImage, WzImage) => true,
        (WzImageProperty and IPropertyContainer, WzImageProperty and IPropertyContainer) => true,
        _ => false,
    };

    private static IEnumerable<WzObject> XmlChildren(WzObject node) => node switch
    {
        WzDirectory d => d.WzDirectories.Cast<WzObject>().Concat(d.WzImages),
        IPropertyContainer c => c.WzProperties,
        _ => [],
    };

    /// <summary>Removes what isn't picked from an imported node that's partly picked.</summary>
    private static void Trim(WzObject node, string prefix, XmlSelection selection)
    {
        foreach (var child in XmlChildren(node).ToList())
        {
            var childPath = prefix + child.Name;
            if (selection.Picked(childPath)) continue;
            if (selection.Under(childPath)) Trim(child, childPath + "/", selection);
            else child.Remove();
        }
    }

    private static Func<string, WzObject?> ExistingIn(object container) => container switch
    {
        WzDirectory directory => n => ChildOf(directory, n),
        IPropertyContainer properties => n => properties[n],
        _ => throw new InvalidDataException("XML can't be imported here."),
    };

    /// <summary>What one XML file puts into <paramref name="container"/>: images and folders, or properties.</summary>
    /// <param name="pictures">Gets each canvas' basedata, which MapleLib isn't given: its own decoding picks a format
    /// from the pixels, often a lossy one (see WzService.CanvasUpload.cs).</param>
    private static IEnumerable<WzObject> ReadXmlNodes(string fileName, Stream xml, WzFile file, object container,
        Dictionary<WzCanvasProperty, string> pictures)
    {
        var temp = System.IO.Path.GetTempFileName();
        List<WzObject> parsed;
        Dictionary<string, string> basedata;
        try
        {
            var doc = new XmlDocument();
            // The same settings MapleLib reads with: internal entities work, external ones can't reach anything.
            using (var reader = XmlReader.Create(xml, new XmlReaderSettings
                   { DtdProcessing = DtdProcessing.Parse, XmlResolver = null, MaxCharactersFromEntities = 1_000_000 }))
                doc.Load(reader);
            basedata = TakeBasedata(doc);
            doc.Save(temp);
            parsed = new WzXmlDeserializer(false, file.EncryptionIv ?? new byte[4]).ParseXML(temp);
        }
        catch (Exception ex) when (ex is XmlException or InvalidDataException or FormatException or ArgumentException)
        {
            throw new InvalidDataException($"“{fileName}” isn't server XML: {ex.Message}");
        }
        finally
        {
            File.Delete(temp);
        }

        foreach (var node in parsed) MatchPictures(node, node.Name, basedata, pictures);

        var result = new List<WzObject>();
        foreach (var node in parsed)
        {
            if (node is WzImage image)
            {
                image.Parsed = true;
                if (container is WzDirectory)
                {
                    image.Name = ImportedImageName(image.Name, fileName);
                    result.Add(image);
                }
                else
                    result.AddRange(image.WzProperties.ToList());
            }
            else if (container is WzDirectory)
                result.Add(node);
            else
                throw new InvalidDataException($"“{fileName}” holds folders, which only go into the file or a folder.");
        }
        return result;
    }

    /// <summary>
    /// Strips each canvas' basedata from the document, keyed by the canvas' path from the top image or folder
    /// ("UIWindow.img/SkillEx/main/backgrnd"). The canvases keep their width and height, so MapleLib makes them empty.
    /// </summary>
    private static Dictionary<string, string> TakeBasedata(XmlDocument doc)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        if (doc.DocumentElement is not { } root) return result;
        foreach (var canvas in root.GetElementsByTagName("canvas").Cast<XmlElement>().ToList())
        {
            var data = canvas.GetAttribute("basedata");
            if (data.Length == 0) continue;
            canvas.RemoveAttribute("basedata");
            var names = new List<string>();
            // An xmldump's root is a wrapper, not a node; an .img.xml's root is the image.
            for (var e = canvas; e != null && (e != root || root.Name != "xmldump"); e = e.ParentNode as XmlElement)
                names.Add(e.GetAttribute("name"));
            names.Reverse();
            result.TryAdd(string.Join('/', names), data);
        }
        return result;
    }

    private static void MatchPictures(WzObject node, string key, Dictionary<string, string> basedata, Dictionary<WzCanvasProperty, string> pictures)
    {
        if (node is WzCanvasProperty canvas && basedata.TryGetValue(key, out var data)) pictures[canvas] = data;
        foreach (var child in XmlChildren(node)) MatchPictures(child, key + "/" + child.Name, basedata, pictures);
    }

    /// <summary>Gives every canvas under <paramref name="node"/> that had basedata its picture, as BGRA8888.</summary>
    private static void StorePictures(WzObject node, Dictionary<WzCanvasProperty, string> pictures)
    {
        if (node is WzCanvasProperty canvas && pictures.TryGetValue(canvas, out var data))
        {
            Pixels pixels;
            try { pixels = DecodeImage(Convert.FromBase64String(data)); }
            catch (Exception ex) when (ex is FormatException or InvalidDataException or ArgumentException)
            {
                throw new InvalidDataException($"Canvas “{canvas.Name}” has basedata that isn't a picture: {ex.Message}");
            }
            ReplacePicture(canvas, pixels, WzPngFormat.Format2);
        }
        foreach (var child in XmlChildren(node).ToList()) StorePictures(child, pictures);
    }

    /// <summary>The image's own name with ".img", or the file's ("0100100.img.xml" -> "0100100.img") when it has none.</summary>
    private static string ImportedImageName(string name, string fileName)
    {
        if (string.IsNullOrWhiteSpace(name)) name = System.IO.Path.GetFileNameWithoutExtension(fileName);
        if (!name.EndsWith(".img", StringComparison.OrdinalIgnoreCase)) name += ".img";
        return name;
    }

    private static void AddImported(object container, WzObject node)
    {
        switch (node)
        {
            case WzDirectory directory: ((WzDirectory)container).AddDirectory(directory); break;
            case WzImage image: ((WzDirectory)container).AddImage(image); break;
            case WzImageProperty property:
                ((IPropertyContainer)container).AddProperty(property);
                MarkChanged(container);
                break;
        }
    }
}
