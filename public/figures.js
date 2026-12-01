import { figureTools } from "./figure-tools.js";

const list = document.getElementById("figure-tools");
const template = document.getElementById("figure-tool");
for (const tool of figureTools) {
  const row = template.content.cloneNode(true);
  row.querySelector("a").href = tool.page;
  row.querySelector("img").src = tool.icon;
  row.querySelector("strong").textContent = tool.title;
  row.querySelector(".figure-description").textContent = tool.description;
  list.append(row);
}
