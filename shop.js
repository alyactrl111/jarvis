// Your shops and products: what the Shop tab shows.
// This file is PUBLIC (anyone can read it), so:
//   - Never put a Gumroad token or Etsy key here. You paste the Gumroad token once in the Shop tab; it stays on your phone.
//   - Never put the planner PDFs in this repo. Anyone could download them for free.

// Your shop links. Paste them between the quotes once your shops are live.
window.SHOP_STORES = {
  gumroad: "", // e.g. "https://yourname.gumroad.com"
  etsy: "",    // e.g. "https://www.etsy.com/shop/YourShopName"
};

// Your products. To add one, copy a block and change the details.
window.SHOP_PRODUCTS = [
  {
    name: "2027 Printable Planner – Sage & Blush",
    short: "2027 Planner",
    price: 7, // dollars
    cover: "shop/planner-2027-cover.jpg",
    pages: "shop/planner-2027-pages.jpg",
    listing: "shop/planner-2027-listing.md", // title, description and tags, for the "Copy listing" button
    gumroad: "", // this product's Gumroad link
    etsy: "",    // this product's Etsy link
  },
];
