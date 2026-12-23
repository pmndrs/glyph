//! Languages by their OpenType tags, as HarfBuzz 15.2.0 names them: `hb_ot_tag_to_language`. Fonts
//! with Apple's tables name languages the other way.

/// Tags without their spaces, and the names that are not just the tag in small letters.
#[rustfmt::skip]
const NAMES: &[&str] = &[
    "ABA=abq ABK=ab AFK=af AFR=aa AGW=ahg AKA=ak ALS=gsw AMH=am APPH=und-fonnapa ARA=ar ARG=an",
    "ARI=aiw ARK=rki ASM=as AVR=av AYM=ay AZE=az BAD=bfq BAD0=bad BAG=bfy BAL=krc BAU=bci BBR=ber",
    "BCH=bcq BEL=be BEN=bn BGR=bg BHI=bhb BIL=byn BIS=bi BKF=bla BLI=bal BLN=bjt BLT=bft BMB=bm",
    "BML=bai BOS=bs BRE=br BRI=bra BRM=my BSH=ba BTI=beb CAT=ca CCHN=cco CHA=ch CHE=ce CHG=sgw",
    "CHH=hne CHI=ny CHK=ckt CHK0=chk CHU=cv CMR=swb COR=kw COS=co CPP=crp CRE=cr CRR=crx CRT=crh",
    "CSL=cu CSY=cs DAN=da DCR=cwd DEU=de DGR=doi DHV=dv DIV=dv DJR=dje DJR0=djr DNG=ada DNK=din",
    "DRI=prs DUJ=dwu DUN=dng DZN=dz EBI=igb ECR=crj EDO=bin ELL=el ENG=en ERZ=myv ESP=es ETI=et",
    "EUQ=eu EVK=evn EVN=eve EWE=ee FAN=acf FAN0=fan FAR=fa FIN=fi FJI=fj FLE=vls FNE=enf FOS=fo",
    "FRA=fr FRI=fy FRL=fur FTA=fuf FUL=ff GAD=gaa GAE=gd GAL=gl GAW=gbm GIL=niv GIL0=gil GMZ=guk",
    "GRN=kl GRO=grt GUA=gn GUJ=gu HAI=ht HAI0=hai HAL=cfm HAR=hoj HAU=ha HBN=amf HER=hz HIN=hi",
    "HMA=mrj HMO=ho HO=hoc HRI=har HRV=hr HUN=hu HYE=hyw HYE0=hy IBO=ig IDO=io ILE=ie INA=ia IND=id",
    "ING=inh INU=iu INUK=iu IPK=ik IPPH=und-fonipa IRI=ga IRT=ghc ISL=is ISM=smn ITA=it IWR=he",
    "JAN=ja JAV=jv JII=yi JUD=lad JUL=dyu KAB=kbd KAB0=kab KAC=kfr KAL=kln KAN=kn KAR=krc KAT=ka",
    "KAZ=kk KEB=ktb KGE=und-geok KHA=kjh KHK=kca KHM=km KHN=kht KHS=kca KHV=kca KIK=ki KIR=ky",
    "KIS=kqs KKN=kex KLM=xal KMB=kam KMN=kfy KMO=kmw KMS=kxc KNR=kr KOD=kfa KOH=okm KOM=kv KON=ktu",
    "KON0=kg KOP=koi KOR=ko KOZ=kpv KPL=kpe KRK=kaa KRM=kdr KRN=kar KRT=kqy KSH=ks KSH0=ksh KSI=kha",
    "KSM=sjd KUA=kj KUI=uki KUL=kfx KUR=ku KUU=kru KUY=kdt KYK=kpy LAD=lld LAH=bfu LAK=lbe LAM=lmn",
    "LAO=lo LAT=la LAZ=lzz LCR=crm LDK=lbj LIM=li LIN=ln LMA=mhr LMB=lif LMW=ngl LRC=bqi LSB=dsb",
    "LSM=smj LTH=lt LTZ=lb LUB=lu LUG=lg LUH=luy LVI=lv MAH=mh MAJ=mpe MAK=vmw MAL=ml MAN=mns",
    "MAP=arn MAR=mr MAW=mwr MBN=kmb MCH=mnc MCR=crm MDE=men MEN=mym MIZ=lus MKD=mk MKR=mak MLE=mdy",
    "MLG=mg MLN=mlq MLR=ml MLY=ms MND=mnk MNG=mn MNK=man MNX=gv MOK=mdf MOL=ro-md MON=mnw MONT=mnw-",
    "th MOR=ary MRI=mi MTH=mai MTS=mt MUN=unr NAN=gld NAS=nsk NAU=na NAV=nv NCR=csw NDB=nd NDG=ng",
    "NEP=ne NHC=csw NIS=njz NKL=nyn NKO=nqo NLD=nl NOR=no NSM=se NTA=nod NTO=eo NYN=nn OCI=oc",
    "OCR=ojs OJB=oj ORI=or ORO=om OSS=os PAA=sam PAL=pi PAN=pa PAP=plp PAP0=pap PAS=ps PGR=el-",
    "polyton PIL=fil PLG=pce PLG0=plg PLK=pl PTG=pt QIN=bgr QUZ=qu RBU=bxr RCR=atj RMS=rm ROM=ro",
    "ROY=rom RSY=rue RUA=rw RUN=rn RUS=ru SAD=sck SAN=sa SAY=chp SEK=xan SGO=sg SIB=sjo SIG=stv",
    "SKS=sms SKY=sk SLA=den SLV=sl SML=so SMO=sm SNA=seh SNA0=sn SND=sd SNH=si SOG=gru SOT=st",
    "SQI=sq SRB=sr SRD=sc SRK=skr SSL=xsl SSM=sma SUN=su SUR=suq SVE=sv SWA=aii SWK=sw SWZ=ss",
    "SXT=xnj SYRE=und-syre SYRJ=und-syrj SYRN=und-syrn TAJ=tg TAM=ta TAT=tt TCR=cwd TEL=te TGL=tl",
    "TGN=to TGR=tig TGY=ti THA=th THT=ty TIB=bo TKM=tk TMN=tem TNA=tn TNE=enh TNG=toi TOD=xwo",
    "TOD0=tod TRK=tr TSG=ts TUA=tru TUL=tcy TUV=tyv TWI=tw UKR=uk UPPH=und-fonupa URD=ur USB=hsb",
    "UYG=ug UZB=uz VEN=ve VIT=vi VOL=vo WA=wbm WAG=wbr WCR=crk WEL=cy WLF=wo WLN=wa XBD=khb XHS=xh",
    "YAK=sah YBA=yo YCR=crj YIM=ii ZHA=za ZHH=zh-hk ZHS=zh-hans ZHT=zh-hant ZHTM=zh-mo ZND=zne",
    "ZUL=zu",
];

/// Tags of the languages a name takes in: the language itself, and with a region or script.
pub fn within(name: &str) -> Vec<[u8; 4]> {
    let name = name.to_ascii_lowercase().replace('_', "-");
    let is_within = |of: &str| {
        of.strip_prefix(&name)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('-'))
    };
    let known = NAMES.iter().flat_map(|line| line.split(' '));
    let known: Vec<_> = known.filter_map(|entry| entry.split_once('=')).collect();
    let mut tags: Vec<&str> = known
        .iter()
        .filter(|e| is_within(e.1))
        .map(|e| e.0)
        .collect();
    let own = name.to_ascii_uppercase();
    let is_own = own.len() == 3 && own.bytes().all(|c| c.is_ascii_uppercase());
    if is_own && known.iter().all(|e| e.0 != own) {
        tags.push(&own);
    }
    let pad = |tag: &str| {
        let mut all = [b' '; 4];
        all[..tag.len()].copy_from_slice(tag.as_bytes());
        all
    };
    tags.into_iter().map(pad).collect()
}

/// The name of the language a tag stands for.
pub fn name_of(tag: [u8; 4]) -> String {
    let tag = String::from_utf8_lossy(&tag).trim_end().to_owned();
    let mut known = NAMES.iter().flat_map(|line| line.split(' '));
    let name = known.find_map(|entry| entry.strip_prefix(&tag)?.strip_prefix('='));
    name.map_or_else(|| tag.to_ascii_lowercase(), str::to_owned)
}
