// Renders sample items with each CSL file given on the command line (developer tool)
use ibid_core::csl::hayagriva_renderer::render_bibliography_list;
use ibid_core::types::CslItem;
fn main() {
    let items: Vec<CslItem> = serde_json::from_str(r#"[
      {"id":"w","type":"article-journal","title":"Molecular structure of nucleic acids","author":[{"family":"Watson","given":"J. D."},{"family":"Crick","given":"F. H. C."}],"container-title":"Nature","container-title-short":"Nature","volume":"171","issue":"4356","page":"737-738","issued":{"date-parts":[[1953,4,25]]},"DOI":"10.1038/171737a0"},
      {"id":"a","type":"book","title":"Alpha book","author":[{"family":"Adams","given":"Ann"}],"publisher":"Oxford University Press","publisher-place":"Oxford","issued":{"date-parts":[[2001]]},"edition":"2"},
      {"id":"c","type":"chapter","title":"A chapter","author":[{"family":"Chen","given":"Li"}],"editor":[{"family":"Diaz","given":"M."}],"container-title":"Edited volume","publisher":"Springer","publisher-place":"Cham","page":"10-25","issued":{"date-parts":[[2019]]}},
      {"id":"x","type":"webpage","title":"Guidance on masks","author":[{"literal":"World Health Organization"}],"container-title":"WHO","URL":"https://www.who.int/masks","issued":{"date-parts":[[2020,6,5]]},"accessed":{"date-parts":[[2024,1,2]]}}
    ]"#).unwrap();
    for path in std::env::args().skip(1) {
        let xml = std::fs::read_to_string(&path).unwrap();
        println!("== {path}");
        match render_bibliography_list(&items, &xml) {
            Ok(list) => for e in list { println!("{:>5} | {}", e.label, e.text); },
            Err(e) => println!("ERROR {e}"),
        }
    }
}
