//! Walks a KiCad schematic hierarchy from its root sheet and draws each sheet instance as one
//! page of a scene.

use std::borrow::Cow;
use std::collections::HashMap;

use anyhow::{Context, Result, bail};

use crate::geometry::{Point, point};
use crate::read::{child_point, expand, xy};
use crate::scene::{Page, Pen, Rgba, Scene, Schematic, SchematicItem, SchematicLayer};
use crate::sexpr::{Expr, Tree};
use crate::stroke::Stroke;
use crate::text::{HAlign, TextStyle, VAlign, stroke_text};

mod connectivity;
mod items;
mod label;
mod pin;
mod symbol;
mod worksheet;

use connectivity::Scope;
pub use connectivity::{Connectivity, SchematicNets};

/// Schematic files store lengths in mm; KiCad's schematic defaults are in mils.
const MIL: f64 = 0.0254;
/// Reused sheets multiply pages, so a few small files could otherwise expand without bound.
const MAX_PAGES: usize = 1000;

/// Reads files by project-relative path.
pub type Read<'r> = dyn FnMut(&str) -> Result<Vec<u8>> + 'r;

/// Draws the hierarchy under `root`, a `.kicad_sch` path that `read` accepts. Sheet files
/// resolve against their containing sheet's directory, as KiCad's loader does.
pub fn scene(root: &str, read: &mut Read) -> Result<(Vec<u8>, Connectivity)> {
    let project = root
        .strip_suffix(".kicad_sch")
        .map(|stem| format!("{stem}.kicad_pro"))
        .and_then(|path| read(&path).ok());
    let settings = Settings::from_project(project.as_deref());
    let mut hierarchy = Hierarchy::default();
    let root_text = utf8(read(root).with_context(|| format!("reading {root}"))?, root)?;
    let root_file = hierarchy.add_file(root.to_owned(), Ok(root_text));
    if let Err(error) = &hierarchy.files[root_file].text {
        bail!("{error}");
    }
    hierarchy.discover(root_file, read)?;

    let mut scene = Scene::<Schematic>::default();
    for page in &hierarchy.pages {
        scene.add_page(Page {
            name: page.name.clone(),
            path: page.path.clone(),
            file: hierarchy.files[page.file].path.clone(),
            number: page.number.clone(),
            parent: page.parent,
            paper: hierarchy.files[page.file]
                .info
                .as_ref()
                .map_or(A4, |info| info.paper),
            error: page.error(&hierarchy),
        });
    }
    let page_count = hierarchy.pages.len();
    let mut connectivity = Connectivity::new(
        (0..page_count as u32)
            .map(|page| sheet_path(&hierarchy, page))
            .collect(),
    );
    for (file_index, file) in hierarchy.files.iter().enumerate() {
        let tree = match &file.text {
            Ok(text) => Some(Tree::file(text, "kicad_sch")?),
            Err(_) => None,
        };
        for (index, page) in hierarchy.pages.iter().enumerate() {
            if page.file != file_index {
                continue;
            }
            let root = tree
                .as_ref()
                .filter(|_| page.cycle.is_none())
                .map(Tree::root);
            let mut painter = Painter::new(
                &mut scene,
                &mut connectivity,
                &settings,
                &hierarchy,
                index as u32,
                page_count,
                root,
            );
            painter.draw();
        }
    }
    connectivity.finish(scene.item_count());
    Ok((scene.encode(), connectivity))
}

fn utf8(bytes: Vec<u8>, path: &str) -> Result<String> {
    String::from_utf8(bytes).with_context(|| format!("{path} is not valid UTF-8"))
}

const A4: [f64; 2] = [297.0, 210.0];

/// The drawing defaults a project's `.kicad_pro` can override, in mm.
struct Settings {
    line_width: f64,
    wire_width: f64,
    bus_width: f64,
    junction_diameter: f64,
    text_offset_ratio: f64,
    label_size_ratio: f64,
    pin_symbol_size: f64,
    variables: HashMap<String, String>,
}

impl Settings {
    fn from_project(project: Option<&[u8]>) -> Settings {
        let json: serde_json::Value = project
            .and_then(|bytes| serde_json::from_slice(bytes).ok())
            .unwrap_or_default();
        let drawing = &json["schematic"]["drawing"];
        let number = |value: &serde_json::Value, default: f64| value.as_f64().unwrap_or(default);
        let default_class = json["net_settings"]["classes"]
            .as_array()
            .and_then(|classes| classes.iter().find(|class| class["name"] == "Default"));
        let class = |key: &str, default: f64| {
            default_class.map_or(default, |class| number(&class[key], default))
        };
        let wire_width = class("wire_width", 6.0) * MIL;
        // `junction_size_choice` picks a multiple of the wire width, after `SCH_JUNCTION`.
        let junction_scale = [0.0, 1.7, 4.0, 6.0, 9.0, 12.0]
            [number(&drawing["junction_size_choice"], 3.0).clamp(0.0, 5.0) as usize];
        let variables = json["text_variables"]
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(name, value)| Some((name.clone(), value.as_str()?.to_owned())))
            .collect();
        Settings {
            line_width: number(&drawing["default_line_thickness"], 6.0) * MIL,
            wire_width,
            bus_width: class("bus_width", 12.0) * MIL,
            junction_diameter: wire_width * junction_scale,
            text_offset_ratio: number(&drawing["text_offset_ratio"], 0.15),
            label_size_ratio: number(&drawing["label_size_ratio"], 0.375),
            pin_symbol_size: number(&drawing["pin_symbol_size"], 25.0) * MIL,
            variables,
        }
    }
}

struct File {
    path: String,
    /// The file's text, or why it couldn't be read.
    text: Result<String, String>,
    info: Option<FileInfo>,
}

/// What discovery needs from a sheet file before drawing it.
struct FileInfo {
    uuid: String,
    paper: [f64; 2],
    sheets: Vec<SheetInfo>,
    /// KiCad 6 keeps page numbers in the root's `sheet_instances`, keyed by sheet path.
    legacy_pages: HashMap<String, String>,
    /// KiCad 6 keeps references in the root's `symbol_instances`, keyed by symbol path.
    legacy_symbols: HashMap<String, (String, Option<i64>)>,
}

struct SheetInfo {
    uuid: String,
    name: String,
    file: String,
    /// Page numbers by the instance path of the page holding the sheet.
    pages: HashMap<String, String>,
}

/// One page per sheet instance, each followed by its sheets' subtrees in file order.
struct PageInfo {
    file: usize,
    name: String,
    /// Sheet UUIDs from the root, `/` for the root itself.
    path: String,
    number: String,
    parent: Option<u32>,
    /// Child pages by the UUID of the sheet that opens them.
    children: HashMap<String, u32>,
    /// Set when the sheet includes one of its ancestors, which KiCad refuses to load.
    cycle: Option<String>,
}

impl PageInfo {
    fn error(&self, hierarchy: &Hierarchy) -> Option<String> {
        self.cycle
            .clone()
            .or_else(|| hierarchy.files[self.file].text.as_ref().err().cloned())
    }
}

#[derive(Default)]
struct Hierarchy {
    files: Vec<File>,
    file_ids: HashMap<String, usize>,
    pages: Vec<PageInfo>,
}

impl Hierarchy {
    fn add_file(&mut self, path: String, text: Result<String, String>) -> usize {
        let info = match &text {
            Ok(text) => Tree::file(text, "kicad_sch")
                .map(|tree| FileInfo::read(tree.root()))
                .map_err(|error| format!("{path}: {error}")),
            Err(error) => Err(error.clone()),
        };
        let (text, info) = match info {
            Ok(info) => (text, Some(info)),
            Err(error) => (Err(error), None),
        };
        let id = self.files.len();
        self.file_ids.insert(path.clone(), id);
        self.files.push(File { path, text, info });
        id
    }

    fn file(&mut self, path: &str, read: &mut Read) -> usize {
        if let Some(&id) = self.file_ids.get(path) {
            return id;
        }
        let text = read(path)
            .and_then(|bytes| utf8(bytes, path))
            .map_err(|error| format!("{error:#}"));
        self.add_file(path.to_owned(), text)
    }

    fn root_info(&self) -> Option<&FileInfo> {
        self.files.first()?.info.as_ref()
    }

    /// The KiCad 7+ instance path of a page: the root's UUID, then the sheet UUIDs.
    fn instance_path(&self, page: &PageInfo) -> String {
        let root = self.root_info().map_or("", |info| &info.uuid);
        match page.path.as_str() {
            "/" => format!("/{root}"),
            path => format!("/{root}{path}"),
        }
    }

    fn discover(&mut self, root: usize, read: &mut Read) -> Result<()> {
        let number = self
            .root_info()
            .and_then(|info| info.legacy_pages.get("/").cloned())
            .unwrap_or_else(|| "1".to_owned());
        self.pages.push(PageInfo {
            file: root,
            name: "Root".to_owned(),
            path: "/".to_owned(),
            number,
            parent: None,
            children: HashMap::new(),
            cycle: None,
        });
        self.discover_sheets(0, &mut vec![root], read)
    }

    /// Adds a page for each sheet on `page`, each followed by its own sheets' pages.
    /// `ancestors` holds the files from the root down to `page`.
    fn discover_sheets(
        &mut self,
        page: u32,
        ancestors: &mut Vec<usize>,
        read: &mut Read,
    ) -> Result<()> {
        let page_info = &self.pages[page as usize];
        let instance = self.instance_path(page_info);
        let parent_path = page_info.path.clone();
        let file = &self.files[page_info.file];
        let directory = file
            .path
            .rsplit_once('/')
            .map_or("", |(directory, _)| directory)
            .to_owned();
        let Some(info) = file.info.as_ref() else {
            return Ok(());
        };
        let sheets: Vec<(String, String, String, Option<String>)> = info
            .sheets
            .iter()
            .map(|sheet| {
                let number = sheet.pages.get(&instance).cloned();
                (
                    sheet.uuid.clone(),
                    sheet.name.clone(),
                    sheet.file.clone(),
                    number,
                )
            })
            .collect();
        for (uuid, name, file, number) in sheets {
            if self.pages.len() >= MAX_PAGES {
                bail!("the schematic has more than {MAX_PAGES} pages");
            }
            let path = match parent_path.as_str() {
                "/" => format!("/{uuid}"),
                parent => format!("{parent}/{uuid}"),
            };
            let number = number
                .or_else(|| {
                    self.root_info()?
                        .legacy_pages
                        .get(&format!("{path}/"))
                        .cloned()
                })
                .unwrap_or_default();
            let file_path = join(&directory, &file);
            let id = self.file(&file_path, read);
            let child = self.pages.len() as u32;
            let cycle = ancestors
                .contains(&id)
                .then(|| format!("{file_path} includes itself"));
            let recurse = cycle.is_none();
            self.pages.push(PageInfo {
                file: id,
                name,
                path,
                number,
                parent: Some(page),
                children: HashMap::new(),
                cycle,
            });
            self.pages[page as usize].children.insert(uuid, child);
            if recurse {
                ancestors.push(id);
                self.discover_sheets(child, ancestors, read)?;
                ancestors.pop();
            }
        }
        Ok(())
    }
}

/// Joins a sheet file name to its containing sheet's directory, accepting Windows separators.
/// An absolute name, a `..` past the start and a `${NAME}`, which KiCad expands to any path,
/// stay, so the workspace reader sees the escape.
fn join(directory: &str, file: &str) -> String {
    if file.starts_with(['/', '\\']) || file.as_bytes().get(1) == Some(&b':') || file.contains("${")
    {
        return file.replace('\\', "/");
    }
    let mut parts: Vec<&str> = directory
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    for part in file.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => {
                if parts.last().is_some_and(|last| *last != "..") {
                    parts.pop();
                } else {
                    parts.push("..");
                }
            }
            part => parts.push(part),
        }
    }
    parts.join("/")
}

impl FileInfo {
    fn read(root: Expr) -> FileInfo {
        let mut info = FileInfo {
            uuid: String::new(),
            paper: A4,
            sheets: Vec::new(),
            legacy_pages: HashMap::new(),
            legacy_symbols: HashMap::new(),
        };
        for item in root.args() {
            match item.head() {
                Some("uuid") => info.uuid = item.text_arg(0).unwrap_or_default().into_owned(),
                Some("paper") => info.paper = paper(item),
                Some("sheet") => info.sheets.push(SheetInfo::read(item)),
                Some("sheet_instances") => {
                    for path in item.children_named("path") {
                        if let (Some(key), Some(page)) = (path.text_arg(0), path.value("page")) {
                            info.legacy_pages
                                .insert(key.into_owned(), page.into_owned());
                        }
                    }
                }
                Some("symbol_instances") => {
                    for path in item.children_named("path") {
                        if let (Some(key), Some(reference)) =
                            (path.text_arg(0), path.value("reference"))
                        {
                            let unit = path.number_value("unit").map(|unit| unit as i64);
                            info.legacy_symbols
                                .insert(key.into_owned(), (reference.into_owned(), unit));
                        }
                    }
                }
                _ => {}
            }
        }
        info
    }
}

impl SheetInfo {
    fn read(sheet: Expr) -> SheetInfo {
        let mut pages = HashMap::new();
        for project in sheet
            .child("instances")
            .into_iter()
            .flat_map(|instances| instances.children_named("project"))
        {
            for path in project.children_named("path") {
                if let (Some(key), Some(page)) = (path.text_arg(0), path.value("page")) {
                    pages.insert(key.into_owned(), page.into_owned());
                }
            }
        }
        SheetInfo {
            uuid: sheet.value("uuid").unwrap_or_default().into_owned(),
            name: sheet_property(sheet, SHEET_NAME).unwrap_or_default(),
            file: sheet_property(sheet, SHEET_FILE).unwrap_or_default(),
            pages,
        }
    }
}

/// KiCad 7+ property names, then KiCad 6's.
const SHEET_NAME: [&str; 2] = ["Sheetname", "Sheet name"];
const SHEET_FILE: [&str; 2] = ["Sheetfile", "Sheet file"];

fn sheet_property(sheet: Expr, names: [&str; 2]) -> Option<String> {
    sheet
        .children_named("property")
        .find(|property| {
            property
                .text_arg(0)
                .is_some_and(|name| names.contains(&name.as_ref()))
        })
        .and_then(|property| Some(property.text_arg(1)?.into_owned()))
}

/// The paper size in mm with portrait applied, from `(paper "A4" portrait)` or
/// `(paper "User" 200 100)`.
fn paper(item: Expr) -> [f64; 2] {
    let name = item.text_arg(0).unwrap_or_default();
    let size = match name.as_ref() {
        "A5" => [210.0, 148.0],
        "A4" => A4,
        "A3" => [420.0, 297.0],
        "A2" => [594.0, 420.0],
        "A1" => [841.0, 594.0],
        "A0" => [1189.0, 841.0],
        "A" | "USLetter" => [11000.0 * MIL, 8500.0 * MIL],
        "B" | "USLedger" => [17000.0 * MIL, 11000.0 * MIL],
        "C" => [22000.0 * MIL, 17000.0 * MIL],
        "D" => [34000.0 * MIL, 22000.0 * MIL],
        "E" => [44000.0 * MIL, 34000.0 * MIL],
        "USLegal" => [14000.0 * MIL, 8500.0 * MIL],
        "GERBER" => [32000.0 * MIL, 32000.0 * MIL],
        "User" => match (item.number_arg(1), item.number_arg(2)) {
            (Some(width), Some(height)) if width > 0.0 && height > 0.0 => [width, height],
            _ => [17000.0 * MIL, 11000.0 * MIL],
        },
        _ => A4,
    };
    if item.has_flag("portrait") && size[0] > size[1] {
        [size[1], size[0]]
    } else {
        size
    }
}

/// Text placement and look from an item's `(effects …)`.
#[derive(Clone, Copy)]
struct Effects {
    /// Glyph width in `x` and height in `y`.
    size: Point,
    thickness: f64,
    bold: bool,
    italic: bool,
    h_align: HAlign,
    v_align: VAlign,
    hidden: bool,
    color: Option<Rgba>,
    line_spacing: f64,
}

impl Effects {
    fn read(item: Expr) -> Effects {
        let effects = item.child("effects");
        let font = effects.and_then(|effects| effects.child("font"));
        let size = font
            .and_then(|font| font.child("size"))
            .and_then(xy)
            .map_or(point(1.27, 1.27), |size| point(size.y, size.x));
        let justify = effects.and_then(|effects| effects.child("justify"));
        let justified = |flag: &str| justify.is_some_and(|justify| justify.has_flag(flag));
        Effects {
            size,
            thickness: font
                .and_then(|font| font.number_value("thickness"))
                .unwrap_or(0.0),
            bold: font.is_some_and(|font| font.flag("bold")),
            italic: font.is_some_and(|font| font.flag("italic")),
            h_align: if justified("left") {
                HAlign::Left
            } else if justified("right") {
                HAlign::Right
            } else {
                HAlign::Center
            },
            v_align: if justified("top") {
                VAlign::Top
            } else if justified("bottom") {
                VAlign::Bottom
            } else {
                VAlign::Center
            },
            hidden: item.flag("hide") || effects.is_some_and(|effects| effects.flag("hide")),
            color: font.and_then(color),
            line_spacing: font
                .and_then(|font| font.number_value("line_spacing"))
                .unwrap_or(1.0),
        }
    }

    /// KiCad's `GetEffectiveTextPenWidth` with the schematic's default line width.
    fn pen_width(&self, default: f64) -> f64 {
        let pen = if self.thickness > 1e-6 {
            self.thickness
        } else if self.bold {
            self.size.x / 5.0
        } else if default > 0.0 {
            default
        } else {
            self.size.x / 8.0
        };
        pen.min(self.size.x.abs().min(self.size.y.abs()) * 0.25)
    }

    fn style(&self, default_pen: f64, degrees: f64) -> TextStyle {
        TextStyle {
            size: self.size,
            pen_width: self.pen_width(default_pen),
            degrees,
            mirrored: false,
            italic: self.italic,
            h_align: self.h_align,
            v_align: self.v_align,
            line_spacing: self.line_spacing,
        }
    }
}

/// A `(color r g b a)` child, or `None` for KiCad's "use the theme" zero color.
fn color(item: Expr) -> Option<Rgba> {
    let color = item.child("color")?;
    let channel = |index| color.number_arg(index).unwrap_or(0.0);
    let rgba = [
        channel(0).clamp(0.0, 255.0) as u8,
        channel(1).clamp(0.0, 255.0) as u8,
        channel(2).clamp(0.0, 255.0) as u8,
        (channel(3).clamp(0.0, 1.0) * 255.0).round() as u8,
    ];
    (rgba != [0, 0, 0, 0]).then_some(rgba)
}

#[derive(Clone, Copy, PartialEq)]
enum Fill {
    None,
    /// With the outline's color.
    Outline,
    /// With the theme's background color for the shape's layer.
    Background,
    Color(Rgba),
}

impl Fill {
    fn read(item: Expr) -> Fill {
        let Some(fill) = item.child("fill") else {
            return Fill::None;
        };
        match fill.value("type").as_deref() {
            Some("outline") => Fill::Outline,
            Some("background") => Fill::Background,
            Some("color") => color(fill).map_or(Fill::None, Fill::Color),
            // Sheets write only `(fill (color …))`.
            None => color(fill)
                .filter(|color| color[3] > 0)
                .map_or(Fill::None, Fill::Color),
            _ => Fill::None,
        }
    }
}

/// The 2×2 orientation of a placed symbol, after KiCad's `TRANSFORM`.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Orientation {
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
}

impl Orientation {
    const IDENTITY: Orientation = Orientation {
        x1: 1.0,
        y1: 0.0,
        x2: 0.0,
        y2: 1.0,
    };

    /// `(at x y angle)` then `(mirror x|y)`, composed as `SCH_SYMBOL::SetOrientation` does.
    fn of_symbol(item: Expr) -> Orientation {
        let degrees = item
            .child("at")
            .and_then(|at| at.number_arg(2))
            .unwrap_or(0.0);
        let [x1, y1, x2, y2] = match degrees.rem_euclid(360.0).round() as i64 {
            90 => [0.0, 1.0, -1.0, 0.0],
            180 => [-1.0, 0.0, 0.0, -1.0],
            270 => [0.0, -1.0, 1.0, 0.0],
            _ => [1.0, 0.0, 0.0, 1.0],
        };
        let mut orientation = Orientation { x1, y1, x2, y2 };
        match item.value("mirror").as_deref() {
            Some("x") => orientation = orientation.then(Orientation::new(1.0, 0.0, 0.0, -1.0)),
            Some("y") => orientation = orientation.then(Orientation::new(-1.0, 0.0, 0.0, 1.0)),
            _ => {}
        }
        orientation
    }

    fn new(x1: f64, y1: f64, x2: f64, y2: f64) -> Orientation {
        Orientation { x1, y1, x2, y2 }
    }

    fn then(self, temp: Orientation) -> Orientation {
        Orientation {
            x1: self.x1 * temp.x1 + self.x2 * temp.y1,
            y1: self.y1 * temp.x1 + self.y2 * temp.y1,
            x2: self.x1 * temp.x2 + self.x2 * temp.y2,
            y2: self.y1 * temp.x2 + self.y2 * temp.y2,
        }
    }

    fn apply(self, p: Point) -> Point {
        point(self.x1 * p.x + self.y1 * p.y, self.x2 * p.x + self.y2 * p.y)
    }

    /// Whether the symbol is turned a quarter, which swaps its fields' orientation.
    fn is_quarter_turn(self) -> bool {
        self.y1 != 0.0
    }
}

/// Where a shape's coordinates go: page coordinates as written, or a placed symbol's library
/// coordinates, whose y points up.
#[derive(Clone, Copy)]
struct Frame {
    origin: Point,
    orientation: Orientation,
    library: bool,
}

impl Frame {
    const PAGE: Frame = Frame {
        origin: point(0.0, 0.0),
        orientation: Orientation::IDENTITY,
        library: false,
    };

    fn place(&self, p: Point) -> Point {
        self.origin + self.direction(p)
    }

    /// Maps a vector without the origin, as KiCad's parser negates library y.
    fn direction(&self, v: Point) -> Point {
        if self.library {
            self.orientation.apply(point(v.x, -v.y))
        } else {
            self.orientation.apply(v)
        }
    }
}

struct Painter<'p, 't, 'a> {
    scene: &'p mut Scene<Schematic>,
    connectivity: &'p mut Connectivity,
    settings: &'p Settings,
    hierarchy: &'p Hierarchy,
    page: u32,
    /// The page's KiCad 7+ instance path, as `instances` entries key it.
    instance: String,
    vars: HashMap<String, String>,
    root: Option<Expr<'t, 'a>>,
    lib_symbols: HashMap<Cow<'a, str>, Expr<'t, 'a>>,
}

impl<'p, 't, 'a> Painter<'p, 't, 'a> {
    fn new(
        scene: &'p mut Scene<Schematic>,
        connectivity: &'p mut Connectivity,
        settings: &'p Settings,
        hierarchy: &'p Hierarchy,
        page: u32,
        page_count: usize,
        root: Option<Expr<'t, 'a>>,
    ) -> Self {
        let info = &hierarchy.pages[page as usize];
        let file = &hierarchy.files[info.file];
        let mut vars = settings.variables.clone();
        // Title block fields read as empty when the file leaves them out.
        for name in [
            "TITLE",
            "ISSUE_DATE",
            "REVISION",
            "COMPANY",
            "KICAD_VERSION",
        ]
        .into_iter()
        .map(str::to_owned)
        .chain((1..=9).map(|number| format!("COMMENT{number}")))
        {
            vars.entry(name).or_default();
        }
        vars.insert("#".to_owned(), info.number.clone());
        vars.insert("##".to_owned(), page_count.to_string());
        vars.insert("SHEETNAME".to_owned(), info.name.clone());
        vars.insert("FILENAME".to_owned(), file_name(&file.path).to_owned());
        vars.insert("SHEETPATH".to_owned(), sheet_path(hierarchy, page));
        let instance = hierarchy.instance_path(info);
        let mut painter = Painter {
            scene,
            connectivity,
            settings,
            hierarchy,
            page,
            instance,
            vars,
            root,
            lib_symbols: HashMap::new(),
        };
        if let Some(root) = root {
            for item in root.args() {
                match item.head() {
                    Some("paper") => {
                        let name = item.text_arg(0).unwrap_or_default().into_owned();
                        painter.vars.insert("PAPER".to_owned(), name);
                    }
                    Some("title_block") => painter.title_block(item),
                    Some("lib_symbols") => {
                        for symbol in item.children_named("symbol") {
                            if let Some(name) = symbol.text_arg(0) {
                                painter.lib_symbols.insert(name, symbol);
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        painter
    }

    fn title_block(&mut self, block: Expr) {
        for entry in block.args() {
            let (key, value) = match entry.head() {
                Some("title") => ("TITLE".to_owned(), entry.text_arg(0)),
                Some("date") => ("ISSUE_DATE".to_owned(), entry.text_arg(0)),
                Some("rev") => ("REVISION".to_owned(), entry.text_arg(0)),
                Some("company") => ("COMPANY".to_owned(), entry.text_arg(0)),
                Some("comment") => match entry.number_arg(0) {
                    Some(number) => (format!("COMMENT{number}"), entry.text_arg(1)),
                    None => continue,
                },
                _ => continue,
            };
            if let Some(value) = value {
                self.vars.insert(key, value.into_owned());
            }
        }
    }

    fn paper(&self) -> [f64; 2] {
        self.scene.kind.pages[self.page as usize].paper
    }

    fn draw(&mut self) {
        self.worksheet();
        let Some(root) = self.root else {
            return;
        };
        for item in root.args() {
            self.item(item);
        }
    }

    fn item(&mut self, item: Expr) {
        match item.head() {
            Some("symbol") => self.symbol(item),
            Some("wire") => self.wire(item, SchematicLayer::Wire, SchematicItem::Wire),
            Some("bus") => self.wire(item, SchematicLayer::Bus, SchematicItem::Bus),
            Some("bus_entry") => self.bus_entry(item),
            Some("junction") => self.junction(item),
            Some("no_connect") => self.no_connect(item),
            Some("label") => self.local_label(item),
            Some("global_label") => self.global_label(item),
            Some("hierarchical_label") => self.hierarchical_label(item),
            Some("netclass_flag" | "directive_label") => self.directive_label(item),
            Some("text") => self.text_item(item),
            Some("text_box") => self.text_box_item(item),
            Some("table") => self.table(item),
            Some("image") => self.image(item),
            Some("sheet") => self.sheet(item),
            Some("rule_area") => {
                for shape in item.args() {
                    if let Some(name) = shape.head().filter(|name| items::is_shape(name)) {
                        self.shape_item(shape, name);
                    }
                }
            }
            Some(name) if items::is_shape(name) => self.shape_item(item, name),
            _ => {}
        }
    }

    fn add(&mut self, parent: Option<u32>, item: SchematicItem) -> u32 {
        self.scene.add(self.page, parent, item)
    }

    /// Records where `item` connects, with a pin's `(reference, number)` or a label's name.
    fn connect(
        &mut self,
        item: impl Into<Option<u32>>,
        at: Point,
        pin: Option<(&str, &str)>,
        name: Option<(Scope, &str)>,
    ) {
        self.connectivity
            .node(self.page, item.into(), at, pin, name);
    }

    fn pen(&mut self, item: u32, kind: SchematicLayer, color: Option<Rgba>) -> Pen {
        Pen {
            item,
            layer: self.scene.page_layer(self.page, kind, color),
        }
    }

    /// Expands `${NAME}` from `fields` and then the page's variables.
    fn expand<'s>(&self, text: &'s str, fields: Option<&HashMap<String, String>>) -> Cow<'s, str> {
        expand(text, |name| {
            fields
                .and_then(|fields| fields.get(&name.to_uppercase()))
                .or_else(|| self.vars.get(name))
                .map(|value| Cow::Owned(value.clone()))
        })
    }

    fn draw_text(&mut self, pen: Pen, text: &str, anchor: Point, style: &TextStyle) {
        for stroke in stroke_text(text, anchor, style) {
            self.scene.polyline(pen, &stroke, style.pen_width, false);
        }
    }

    /// A stroke with KiCad's schematic default width when the file leaves it at 0.
    fn stroke(&self, item: Expr, default_width: f64) -> Stroke {
        let mut stroke = Stroke::from_expr(item, default_width);
        if stroke.width <= 0.0 {
            stroke.width = default_width;
        }
        stroke
    }
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// KiCad's `SHEETPATH` variable: sheet names from the root, `/` separated.
fn sheet_path(hierarchy: &Hierarchy, page: u32) -> String {
    let mut names = Vec::new();
    let mut current = Some(page);
    while let Some(index) = current {
        let info = &hierarchy.pages[index as usize];
        if info.parent.is_some() {
            names.push(info.name.as_str());
        }
        current = info.parent;
    }
    names.reverse();
    let mut path = String::from("/");
    for name in names {
        path.push_str(name);
        path.push('/');
    }
    path
}

/// An item's `(at x y angle)` position and angle.
fn at(item: Expr) -> (Point, f64) {
    let at = item.child("at");
    (
        at.and_then(xy).unwrap_or_default(),
        at.and_then(|at| at.number_arg(2)).unwrap_or(0.0),
    )
}

fn start_end(item: Expr) -> Option<(Point, Point)> {
    Some((child_point(item, "start")?, child_point(item, "end")?))
}

#[cfg(test)]
mod tests;
