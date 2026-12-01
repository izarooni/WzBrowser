using MapleLib.WzLib;
using MapleLib.WzLib.Serializer;

namespace WzBrowser.Api;

/// <param name="Imported">The nodes put in; 0 when the import stopped at <paramref name="Conflicts"/>.</param>
/// <param name="Conflicts">Names the target already holds. When the request said <see cref="NameClash.Ask"/>, nothing was
/// imported or changed.</param>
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

public sealed partial class WzService
{
    /// <summary>
    /// Puts server XML (.img.xml, the classic layout <see cref="ExportImageXml"/> writes, or an xmldump) into a node.
    /// Into the file or a folder, each XML becomes an .img (an xmldump's folders become folders); into an .img or a
    /// property, each XML's top-level properties are added to it. Every file is read before anything changes, so a bad
    /// one, or names already taken when <paramref name="clash"/> is <see cref="NameClash.Ask"/>, leave the file as it was.
    /// </summary>
    public XmlImportResult ImportXml(string id, string? path, IReadOnlyList<(string Name, Stream Xml)> files, NameClash clash)
    {
        if (files.Count == 0) throw new ArgumentException("No XML files were uploaded.");
        var entry = Get(id);
        lock (entry.Lock)
        {
            path = Normalize(path);
            var target = Resolve(entry.File, path);
            object container = target is WzFile f ? f.WzDirectory : target;
            if (container is WzImage image && !image.Parsed) image.ParseImage();
            Func<string, WzObject?> existing = container switch
            {
                WzDirectory directory => n => ChildOf(directory, n),
                IPropertyContainer properties => n => properties[n],
                _ => throw new InvalidDataException($"XML can't be imported into a {Kind(target)}."),
            };

            var nodes = new List<WzObject>();
            foreach (var (name, xml) in files)
                nodes.AddRange(ReadXmlNodes(name, xml, entry.File, container));
            var twice = nodes.GroupBy(n => n.Name).FirstOrDefault(g => g.Count() > 1);
            if (twice != null) throw new InvalidDataException($"“{twice.Key}” is in more than one of the imported files.");

            var conflicts = nodes.Select(n => n.Name).Where(n => existing(n) != null).ToList();
            if (conflicts.Count > 0 && clash == NameClash.Ask) return new XmlImportResult(path, Describe(id, entry), 0, conflicts);

            using var edit = new EditScope(entry).Watch(container);
            foreach (var node in nodes)
            {
                node.Name = PlaceName(node.Name, node, clash == NameClash.Replace, existing);
                AddImported(container, node);
            }
            Touch(entry);
            var into = target is WzObject o ? o.Name : System.IO.Path.GetFileName(entry.Path);
            Record($"Import XML into {into}", edit.Finish());
            return new XmlImportResult(path, Describe(id, entry), nodes.Count, conflicts);
        }
    }

    /// <summary>What one XML file puts into <paramref name="container"/>: images and folders, or properties.</summary>
    private static IEnumerable<WzObject> ReadXmlNodes(string fileName, Stream xml, WzFile file, object container)
    {
        var temp = System.IO.Path.GetTempFileName();
        List<WzObject> parsed;
        try
        {
            using (var output = File.Create(temp)) xml.CopyTo(output);
            parsed = new WzXmlDeserializer(false, file.EncryptionIv ?? new byte[4]).ParseXML(temp);
        }
        catch (Exception ex) when (ex is System.Xml.XmlException or InvalidDataException or FormatException)
        {
            throw new InvalidDataException($"“{fileName}” isn't server XML: {ex.Message}");
        }
        finally
        {
            File.Delete(temp);
        }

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
