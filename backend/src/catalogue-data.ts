/** Catalogue navigation and generated colours. Source files are listed in seed-catalogue.ts. */
type Tree = { [name: string]: Tree | string[] };

// Order here is the order in the sidebar. Names must be unique because the ID
// is the hyphenated name, so qualify repeats ("Kids beds").
export const categoryTree: Tree = {
  Finishes: {
    "Solid colours": [
      "Pinks",
      "Peaches",
      "Yellows",
      "Greens",
      "Blues",
      "Purples",
      "Neutrals",
    ],
    "Floor tiles": [],
    "Wall tiles": [],
    "Wooden flooring": [],
    Wallpaper: [],
    Stone: [],
    Plaster: [],
    "Wall panels": [],
    Laminates: [],
    Fabrics: [],
    "Metal and glass": [],
  },
  Construction: ["Doors", "Windows", "Stairs", "Partitions", "Mouldings"],
  "Living room": [
    "Sofas",
    "Armchairs",
    "Coffee tables",
    "Side tables",
    "TV units",
    "Display cabinets",
  ],
  Bedroom: [
    "Beds",
    "Bedside tables",
    "Wardrobes",
    "Dressers",
    "Dressing tables",
  ],
  "Dining room": ["Dining tables", "Dining chairs", "Sideboards", "Bar stools"],
  Kitchen: [
    "Base cabinets",
    "Wall cabinets",
    "Kitchen islands",
    "Worktops",
    "Sinks and taps",
    "Kitchen appliances",
  ],
  Bathroom: ["Vanities", "Basins", "Toilets", "Showers", "Bathtubs", "Mirrors"],
  "Baby and kid": ["Cots", "Kids beds", "Study tables", "Toy storage"],
  "Home office": ["Desks", "Office chairs", "Bookshelves"],
  Entertainment: ["Televisions", "Audio", "Computers"],
  "Prayer room": ["Mandirs"],
  Utility: ["Laundry", "Shoe racks", "Storage units"],
  Lighting: [
    "Ceiling lights",
    "Pendant lights",
    "Wall lights",
    "Floor lamps",
    "Table lamps",
  ],
  Decor: ["Rugs", "Curtains", "Wall art", "Plants", "Vases"],
  Outdoor: ["Outdoor seating", "Outdoor tables", "Paving", "Decking"],
};

export const slugOf = (name: string) => name.toLowerCase().replaceAll(" ", "-");

export function categoryRows(tree: Tree = categoryTree) {
  const rows: {
    id: string;
    name: string;
    parentId: string | null;
    order: number;
  }[] = [];
  const add = (name: string, parentId: string | null) => {
    const id = slugOf(name);
    if (rows.some((row) => row.id === id))
      throw new Error("Duplicate category " + name);
    rows.push({ id, name, parentId, order: rows.length });
    return id;
  };
  const walk = (node: Tree | string[], parentId: string | null) => {
    if (Array.isArray(node)) for (const name of node) add(name, parentId);
    else
      for (const [name, children] of Object.entries(node))
        walk(children, add(name, parentId));
  };
  walk(tree, null);
  return rows;
}

// sRGB hex. To change a published colour, increment solidRevision.
export const solidRevision = 1;
export const solidColours: Record<string, Record<string, string>> = {
  Pinks: {
    "Ballet Pink": "#fbe3e4",
    Blush: "#f6d5d8",
    "Rose Milk": "#f2c4ce",
    "Dusty Rose": "#e3b7b9",
  },
  Peaches: {
    Shell: "#fbe6d9",
    Peach: "#fad7bf",
    Apricot: "#f8c9a4",
    "Soft Coral": "#f4bfae",
  },
  Yellows: {
    Vanilla: "#fbf1cc",
    "Lemon Ice": "#faf3b8",
    Butter: "#f8e6a8",
    "Honey Milk": "#f2d9a0",
  },
  Greens: {
    Mint: "#cdebda",
    Pistachio: "#dce8be",
    Seafoam: "#bde0d4",
    Sage: "#c5d3bc",
  },
  Blues: {
    "Ice Blue": "#e0eef5",
    "Powder Blue": "#c9dfee",
    Sky: "#b9daf0",
    "Duck Egg": "#c6dedf",
  },
  Purples: {
    Lavender: "#dcd3ee",
    Lilac: "#e4cce6",
    Wisteria: "#c9c1e5",
    "Mauve Mist": "#e6d6df",
  },
  Neutrals: {
    Cream: "#f7f0e1",
    Oat: "#e8ddcb",
    "Soft Greige": "#d9d2c7",
    "Pearl Grey": "#e3e4e3",
  },
};
